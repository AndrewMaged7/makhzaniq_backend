import { endOfRange } from '../../common/dates';
import { Injectable } from '@nestjs/common';
import { PoStatus, Prisma } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { D, Dec } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { nextNumber } from '../../common/numbering';
import { contains, orderBy, skipTake } from '../../common/pagination';
import { assertWarehouseAccess, warehouseFilter } from '../../common/scope';
import { PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assertNotSelfApproval } from '../inventory/approval';
import { LedgerService } from '../inventory/ledger.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { CreatePoDto, PoQuery, ReceivePoDto, ReturnPoDto, UpdatePoDto } from './purchasing.dto';
import { Po, PurchasingRepository } from './purchasing.repository';
import { orderTotals, priceLine } from './totals';

/** draft → submitted → approved → partially_received → received; closed/cancelled under policy. */
@Injectable()
export class PurchasingService {
  constructor(
    private readonly db: PrismaService,
    private readonly repo: PurchasingRepository,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  private actions(t: TenantContext, o: Po) {
    const can = (p: Parameters<typeof t.permissions.has>[0]) => t.permissions.has(p);
    const out: string[] = [];
    if (o.status === 'DRAFT' && can('purchase_order.create')) out.push('edit', 'submit');
    if (o.status === 'SUBMITTED' && can('purchase_order.approve')) out.push('approve', 'reject');
    if (['DRAFT', 'SUBMITTED', 'APPROVED'].includes(o.status) && can('purchase_order.create')) out.push('cancel');
    if (['APPROVED', 'PARTIALLY_RECEIVED'].includes(o.status) && can('purchase_order.receive')) out.push('receive');
    if (o.status === 'PARTIALLY_RECEIVED' && can('purchase_order.approve')) out.push('close');
    if (o.purchaseOrderLines.some((l) => l.receivedQuantity.gt(l.returnedQuantity)) && can('purchase_order.approve')) out.push('return');
    return out;
  }

  private view(t: TenantContext, o: Po) {
    const { organizationId, purchaseOrderLines, goodsReceipts, ...head } = o;
    return {
      ...head,
      itemCount: purchaseOrderLines.length,
      lines: purchaseOrderLines.map(({ organizationId: _o, purchaseOrderId, ...l }) => ({ ...l, remainingQuantity: l.orderedQuantity.minus(l.receivedQuantity) })),
      receipts: goodsReceipts.map((r) => ({ id: r.id, number: r.number, transactionId: r.transactionId, notes: r.notes, createdAt: r.createdAt })),
      allowedActions: this.actions(t, o),
    };
  }

  async list(t: TenantContext, q: PoQuery) {
    const where: Prisma.PurchaseOrderWhereInput = {
      organizationId: t.organizationId,
      warehouseId: warehouseFilter(t, q.warehouseId),
      supplierId: q.supplierId,
      status: q.status,
      orderDate: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOfRange(q.to) : undefined },
      ...(q.search ? { OR: [{ number: contains(q.search) }, { supplier: { name: contains(q.search) } }] } : {}),
    };
    const { skip, take } = skipTake(q);
    const [rows, total] = await this.repo.page(where, orderBy(q, ['orderDate', 'number', 'total', 'createdAt'], 'createdAt'), skip, take);
    return new Paged(rows.map((o) => { const { lines, receipts, ...head } = this.view(t, o); return head; }), { page: q.page, limit: q.limit, total });
  }

  private async find(tx: Tx, t: TenantContext, id: string) {
    const o = await this.repo.find({ id, organizationId: t.organizationId, warehouseId: warehouseFilter(t) }, tx);
    if (!o) throw Errors.notFound();
    return o;
  }

  async get(t: TenantContext, id: string) {
    return this.view(t, await this.find(this.db, t, id));
  }

  private async step(tx: Tx, t: TenantContext, id: string, from: PoStatus[]) {
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${id}::uuid AND "organizationId" = ${t.organizationId}::uuid FOR UPDATE`;
    const o = await this.find(tx, t, id);
    if (!from.includes(o.status)) throw Errors.conflict('INVALID_STATE', `The purchase order is ${o.status}`);
    return o;
  }

  /** Validates references, snapshots names and computes every amount. Client totals do not exist in the API. */
  private async build(tx: Tx, t: TenantContext, dto: CreatePoDto) {
    const organizationId = t.organizationId;
    assertWarehouseAccess(t, dto.warehouseId);
    const supplier = await tx.supplier.findFirst({ where: { organizationId, id: dto.supplierId, status: 'ACTIVE' } });
    if (!supplier) throw Errors.invalid('INVALID_SUPPLIER', 'Unknown or inactive supplier');
    if (!(await tx.warehouse.findFirst({ where: { organizationId, id: dto.warehouseId, status: 'ACTIVE' } }))) throw Errors.invalid('INVALID_WAREHOUSE', 'Unknown or inactive warehouse');
    const products = await tx.product.findMany({ where: { organizationId, id: { in: dto.lines.map((l) => l.productId) }, status: 'ACTIVE' } });
    if (products.length !== dto.lines.length) throw Errors.invalid('INVALID_PRODUCT', 'Unknown or inactive product');
    const priced = dto.lines.map((l) => ({ input: l, amounts: priceLine(l) }));
    const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
    return {
      header: {
        supplierId: supplier.id, warehouseId: dto.warehouseId, currency: org.currency, notes: dto.notes,
        expectedDate: dto.expectedDate ? new Date(dto.expectedDate) : null,
        supplierSnapshot: { name: supplier.name, companyName: supplier.companyName, taxNumber: supplier.taxNumber, address: supplier.address, phone: supplier.phone },
        ...orderTotals(priced.map((p) => p.amounts)),
      },
      lines: priced.map(({ input, amounts }) => {
        const p = products.find((x) => x.id === input.productId)!;
        return {
          organizationId, productId: p.id, productName: p.name, sku: p.sku, orderedQuantity: D(input.quantity), unitPrice: D(input.unitPrice),
          discountPercent: D(input.discountPercent ?? 0), taxPercent: D(input.taxPercent ?? 0), lineTotal: amounts.lineTotal,
        };
      }),
    };
  }

  private async done(tx: Tx, t: TenantContext, id: string, action: string, data: Prisma.PurchaseOrderUncheckedUpdateInput, meta: RequestMeta) {
    await tx.purchaseOrder.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: `purchase_order.${action}`, entity: 'purchase_order', entityId: id }, meta, tx);
    const o = await this.find(tx, t, id);
    await this.notifications.emit({
      organizationId: t.organizationId, type: o.status === 'SUBMITTED' ? 'APPROVAL_REQUEST' : 'PURCHASE_ORDER', title: `Purchase order ${o.number}`, body: `Status: ${o.status}`,
      eventKey: `po:${id}:${o.status}:${o.version}`, resourceType: 'purchase_order', resourceId: id,
      permission: o.status === 'APPROVED' ? 'purchase_order.receive' : 'purchase_order.approve', warehouseIds: [o.warehouseId], excludeUserId: t.userId,
    }, tx);
    return this.view(t, o);
  }

  async create(t: TenantContext, dto: CreatePoDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const { header, lines } = await this.build(tx, t, dto);
      const o = await tx.purchaseOrder.create({ data: { ...header, organizationId: t.organizationId, number: await nextNumber(tx, t.organizationId, 'PO'), createdById: t.userId } });
      await tx.purchaseOrderLine.createMany({ data: lines.map((l) => ({ ...l, purchaseOrderId: o.id })) });
      return this.done(tx, t, o.id, dto.submit ? 'submitted' : 'created', dto.submit ? { status: 'SUBMITTED' } : {}, meta);
    });
  }

  async update(t: TenantContext, id: string, dto: UpdatePoDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const before = await this.step(tx, t, id, ['DRAFT']);
      if (before.version !== dto.version) throw Errors.conflict('STALE_UPDATE', 'The order was changed by someone else, reload it');
      const { header, lines } = await this.build(tx, t, dto);
      await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
      await tx.purchaseOrderLine.createMany({ data: lines.map((l) => ({ ...l, purchaseOrderId: id })) });
      return this.done(tx, t, id, 'updated', { ...header, ...(dto.submit ? { status: 'SUBMITTED' as const } : {}) }, meta);
    });
  }

  submit(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['DRAFT']);
      return this.done(tx, t, id, 'submitted', { status: 'SUBMITTED' }, meta);
    });
  }

  approve(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const o = await this.step(tx, t, id, ['SUBMITTED']);
      await assertNotSelfApproval(tx, t, o.createdById, 'purchase_order.approve');
      return this.done(tx, t, id, 'approved', { status: 'APPROVED', approvedById: t.userId, approvedAt: new Date() }, meta);
    });
  }

  reject(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['SUBMITTED']);
      return this.done(tx, t, id, 'rejected', { status: 'DRAFT' }, meta);
    });
  }

  cancel(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['DRAFT', 'SUBMITTED', 'APPROVED']); // nothing received yet
      return this.done(tx, t, id, 'cancelled', { status: 'CANCELLED' }, meta);
    });
  }

  close(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['PARTIALLY_RECEIVED']);
      return this.done(tx, t, id, 'closed', { status: 'CLOSED' }, meta);
    });
  }

  private netCost(l: { unitPrice: Dec; discountPercent: Dec }) {
    return l.unitPrice.times(D(100).minus(l.discountPercent)).dividedBy(100).toDecimalPlaces(4);
  }

  receive(t: TenantContext, id: string, dto: ReceivePoDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const o = await this.step(tx, t, id, ['APPROVED', 'PARTIALLY_RECEIVED']);
      const items = dto.lines.map((r) => {
        const line = o.purchaseOrderLines.find((l) => l.id === r.lineId);
        if (!line) throw Errors.invalid('INVALID_LINE', 'This line is not part of the order');
        const remaining = line.orderedQuantity.minus(line.receivedQuantity);
        if (D(r.quantity).gt(remaining)) throw Errors.conflict('OVER_RECEIPT', 'More than the remaining quantity', { lineId: line.id, remaining: remaining.toString() });
        return { line, quantity: D(r.quantity), locationId: r.locationId };
      });
      const posted = await this.ledger.post(tx, t, {
        type: 'PURCHASE_RECEIPT', reference: o.number, notes: dto.notes, supplierId: o.supplierId, sourceType: 'purchase_order', sourceId: id,
        lines: items.map((i) => ({ productId: i.line.productId, warehouseId: o.warehouseId, locationId: i.locationId, quantity: i.quantity, unitCost: this.netCost(i.line) })),
      }, meta);
      for (const i of items) await tx.purchaseOrderLine.update({ where: { id: i.line.id }, data: { receivedQuantity: { increment: i.quantity } } });
      const receipt = await tx.goodsReceipt.create({ data: { organizationId: t.organizationId, number: await nextNumber(tx, t.organizationId, 'GRN'), purchaseOrderId: id, transactionId: posted.id, notes: dto.notes, receivedById: t.userId } });
      const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id } });
      const complete = lines.every((l) => l.receivedQuantity.gte(l.orderedQuantity));
      const order = await this.done(tx, t, id, 'received', { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' }, meta);
      return { receiptId: receipt.id, receiptNumber: receipt.number, transactionNumber: posted.number, order };
    });
  }

  /** Goods sent back to the supplier leave stock through the ledger; history stays intact. */
  returnGoods(t: TenantContext, id: string, dto: ReturnPoDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const o = await this.step(tx, t, id, ['PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED']);
      const items = dto.lines.map((r) => {
        const line = o.purchaseOrderLines.find((l) => l.id === r.lineId);
        if (!line) throw Errors.invalid('INVALID_LINE', 'This line is not part of the order');
        const returnable = line.receivedQuantity.minus(line.returnedQuantity);
        if (D(r.quantity).gt(returnable)) throw Errors.conflict('OVER_RETURN', 'More than was received', { lineId: line.id, returnable: returnable.toString() });
        return { line, quantity: D(r.quantity), locationId: r.locationId };
      });
      await this.ledger.post(tx, t, {
        type: 'PURCHASE_RETURN', reason: dto.reason, notes: dto.notes, reference: o.number, supplierId: o.supplierId, sourceType: 'purchase_order', sourceId: id,
        lines: items.map((i) => ({ productId: i.line.productId, warehouseId: o.warehouseId, locationId: i.locationId, quantity: i.quantity.negated(), unitCost: this.netCost(i.line) })),
      }, meta);
      for (const i of items) await tx.purchaseOrderLine.update({ where: { id: i.line.id }, data: { returnedQuantity: { increment: i.quantity } } });
      return this.done(tx, t, id, 'returned', {}, meta);
    });
  }
}
