import { Injectable } from '@nestjs/common';
import { Prisma, TransferStatus } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { D } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { nextNumber } from '../../common/numbering';
import { contains, skipTake } from '../../common/pagination';
import { assertWarehouseAccess } from '../../common/scope';
import { PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { readSettings } from '../organizations/settings';
import { assertNotSelfApproval } from './approval';
import { CreateTransferDto, ReceiveTransferDto, TransferQuery } from './inventory.dto';
import { LedgerService } from './ledger.service';

const include = {
  source: { select: { id: true, name: true } },
  destination: { select: { id: true, name: true } },
  stockTransferLines: { include: { product: { select: { name: true, sku: true, unit: true } } } },
} satisfies Prisma.StockTransferInclude;
type Transfer = Prisma.StockTransferGetPayload<{ include: typeof include }>;

/** requested → pending approval → approved (stock reserved) → dispatched (in transit) → received. */
@Injectable()
export class TransfersService {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  private actions(t: TenantContext, x: Transfer): string[] {
    const at = (w: string) => !t.warehouseIds || t.warehouseIds.includes(w);
    const can = (p: Parameters<typeof t.permissions.has>[0], w: string) => t.permissions.has(p) && at(w);
    const out: string[] = [];
    const src = x.sourceWarehouseId;
    if (x.status === 'PENDING_APPROVAL' && can('inventory.transfer.approve', src)) out.push('approve', 'reject');
    if (['PENDING_APPROVAL', 'APPROVED'].includes(x.status) && can('inventory.transfer.create', src)) out.push('cancel');
    if (x.status === 'APPROVED' && can('inventory.transfer.dispatch', src)) out.push('dispatch');
    if (['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(x.status)) {
      if (can('inventory.transfer.receive', x.destinationWarehouseId)) out.push('receive');
      if (can('inventory.transfer.approve', src)) out.push('return-remaining');
    }
    return out;
  }

  private view(t: TenantContext, x: Transfer) {
    return {
      id: x.id, number: x.number, status: x.status, notes: x.notes, decisionReason: x.decisionReason, source: x.source, destination: x.destination,
      createdAt: x.createdAt, approvedAt: x.approvedAt, dispatchedAt: x.dispatchedAt, completedAt: x.completedAt,
      lines: x.stockTransferLines.map((l) => ({
        productId: l.productId, name: l.product.name, sku: l.product.sku, unit: l.product.unit, quantity: l.quantity, receivedQuantity: l.receivedQuantity, returnedQuantity: l.returnedQuantity,
        inTransit: ['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(x.status) ? l.quantity.minus(l.receivedQuantity).minus(l.returnedQuantity) : D(0),
      })),
      allowedActions: this.actions(t, x),
    };
  }

  private scope(t: TenantContext, warehouseId?: string): Prisma.StockTransferWhereInput {
    if (warehouseId) assertWarehouseAccess(t, warehouseId);
    const ids = warehouseId ? [warehouseId] : t.warehouseIds;
    return { organizationId: t.organizationId, ...(ids ? { AND: [{ OR: [{ sourceWarehouseId: { in: ids } }, { destinationWarehouseId: { in: ids } }] }] } : {}) };
  }

  async list(t: TenantContext, q: TransferQuery) {
    const where: Prisma.StockTransferWhereInput = { ...this.scope(t, q.warehouseId), status: q.status, ...(q.search ? { number: contains(q.search) } : {}) };
    const [rows, total] = await Promise.all([
      this.db.stockTransfer.findMany({ where, include, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.db.stockTransfer.count({ where }),
    ]);
    return new Paged(rows.map((r) => this.view(t, r)), { page: q.page, limit: q.limit, total });
  }

  private async find(tx: Tx, t: TenantContext, id: string) {
    const x = await tx.stockTransfer.findFirst({ where: { id, ...this.scope(t) }, include });
    if (!x) throw Errors.notFound();
    return x;
  }

  async get(t: TenantContext, id: string) {
    return this.view(t, await this.find(this.db, t, id));
  }

  /** Locks the transfer so a step can only happen once, then checks the state. */
  private async step(tx: Tx, t: TenantContext, id: string, from: TransferStatus[], side: 'source' | 'destination') {
    await tx.$queryRaw`SELECT id FROM "StockTransfer" WHERE id = ${id}::uuid AND "organizationId" = ${t.organizationId}::uuid FOR UPDATE`;
    const x = await this.find(tx, t, id);
    assertWarehouseAccess(t, side === 'source' ? x.sourceWarehouseId : x.destinationWarehouseId);
    if (!from.includes(x.status)) throw Errors.conflict('INVALID_STATE', `The transfer is ${x.status}`);
    return x;
  }

  private async reserve(tx: Tx, t: TenantContext, x: Transfer, sign: 1 | -1) {
    await this.ledger.lockProducts(tx, t.organizationId, x.stockTransferLines.map((l) => l.productId));
    for (const l of x.stockTransferLines) await this.ledger.reserve(tx, t.organizationId, x.sourceWarehouseId, l.productId, l.quantity.times(sign));
  }

  private async done(tx: Tx, t: TenantContext, id: string, action: string, data: Prisma.StockTransferUpdateInput, meta: RequestMeta) {
    await tx.stockTransfer.update({ where: { id }, data });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: `transfer.${action}`, entity: 'stock_transfer', entityId: id }, meta, tx);
    const x = await this.find(tx, t, id);
    await this.notifications.emit({ organizationId: t.organizationId, type: 'STOCK_TRANSFER', title: 'Stock transfer update', body: `${x.number} is ${x.status}`, eventKey: `trf:${id}:${x.status}:${Date.now()}`, resourceType: 'stock_transfer', resourceId: id, permission: 'inventory.transfer.receive', warehouseIds: [x.sourceWarehouseId, x.destinationWarehouseId], excludeUserId: t.userId }, tx);
    return this.view(t, x);
  }

  async create(t: TenantContext, dto: CreateTransferDto, meta: RequestMeta) {
    if (dto.sourceWarehouseId === dto.destinationWarehouseId) throw Errors.invalid('SAME_WAREHOUSE', 'Source and destination must differ');
    assertWarehouseAccess(t, dto.sourceWarehouseId);
    return this.db.$transaction(async (tx) => {
      const found = await tx.warehouse.count({ where: { organizationId: t.organizationId, id: { in: [dto.sourceWarehouseId, dto.destinationWarehouseId] }, status: 'ACTIVE' } });
      if (found !== 2) throw Errors.invalid('INVALID_WAREHOUSE', 'Unknown or inactive warehouse');
      const products = await tx.product.count({ where: { organizationId: t.organizationId, id: { in: dto.lines.map((l) => l.productId) }, status: { not: 'ARCHIVED' } } });
      if (products !== dto.lines.length) throw Errors.invalid('INVALID_PRODUCT', 'Unknown or archived product');
      const settings = readSettings((await tx.organization.findUniqueOrThrow({ where: { id: t.organizationId } })).settings);
      const x = await tx.stockTransfer.create({
        data: { organizationId: t.organizationId, number: await nextNumber(tx, t.organizationId, 'TRF'), sourceWarehouseId: dto.sourceWarehouseId, destinationWarehouseId: dto.destinationWarehouseId, status: settings.requireTransferApproval ? 'PENDING_APPROVAL' : 'APPROVED', notes: dto.notes, requestedById: t.userId },
      });
      await tx.stockTransferLine.createMany({ data: dto.lines.map((l) => ({ organizationId: t.organizationId, transferId: x.id, productId: l.productId, quantity: D(l.quantity) })) });
      if (!settings.requireTransferApproval) await this.reserve(tx, t, await this.find(tx, t, x.id), 1);
      else await this.notifications.emit({ organizationId: t.organizationId, type: 'APPROVAL_REQUEST', title: 'Transfer awaiting approval', body: x.number, eventKey: `trf-approve:${x.id}`, resourceType: 'stock_transfer', resourceId: x.id, permission: 'inventory.transfer.approve', warehouseIds: [dto.sourceWarehouseId], excludeUserId: t.userId }, tx);
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'transfer.created', entity: 'stock_transfer', entityId: x.id }, meta, tx);
      return this.view(t, await this.find(tx, t, x.id));
    });
  }

  approve(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const x = await this.step(tx, t, id, ['PENDING_APPROVAL'], 'source');
      await assertNotSelfApproval(tx, t, x.requestedById, 'inventory.transfer.approve');
      await this.reserve(tx, t, x, 1);
      return this.done(tx, t, id, 'approved', { status: 'APPROVED', approvedById: t.userId, approvedAt: new Date() }, meta);
    });
  }

  reject(t: TenantContext, id: string, reason: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['PENDING_APPROVAL'], 'source');
      return this.done(tx, t, id, 'rejected', { status: 'REJECTED', decisionReason: reason }, meta);
    });
  }

  cancel(t: TenantContext, id: string, reason: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const x = await this.step(tx, t, id, ['PENDING_APPROVAL', 'APPROVED'], 'source');
      if (x.status === 'APPROVED') await this.reserve(tx, t, x, -1);
      return this.done(tx, t, id, 'cancelled', { status: 'CANCELLED', decisionReason: reason }, meta);
    });
  }

  dispatch(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const x = await this.step(tx, t, id, ['APPROVED'], 'source');
      await this.reserve(tx, t, x, -1);
      await this.ledger.post(tx, t, {
        type: 'TRANSFER_DISPATCH', reference: x.number, sourceType: 'stock_transfer', sourceId: id,
        lines: x.stockTransferLines.map((l) => ({ productId: l.productId, warehouseId: x.sourceWarehouseId, quantity: l.quantity.negated() })),
      }, meta);
      for (const l of x.stockTransferLines) {
        const p = await tx.product.findUniqueOrThrow({ where: { id: l.productId }, select: { averageCost: true } });
        await tx.stockTransferLine.update({ where: { id: l.id }, data: { unitCost: p.averageCost } });
      }
      return this.done(tx, t, id, 'dispatched', { status: 'DISPATCHED', dispatchedAt: new Date() }, meta);
    });
  }

  receive(t: TenantContext, id: string, dto: ReceiveTransferDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const x = await this.step(tx, t, id, ['DISPATCHED', 'PARTIALLY_RECEIVED'], 'destination');
      const lines = dto.lines.map((r) => {
        const line = x.stockTransferLines.find((l) => l.productId === r.productId);
        if (!line) throw Errors.invalid('INVALID_PRODUCT', 'This product is not part of the transfer');
        const remaining = line.quantity.minus(line.receivedQuantity).minus(line.returnedQuantity);
        if (D(r.quantity).gt(remaining)) throw Errors.conflict('OVER_RECEIPT', 'More than the quantity in transit', { productId: r.productId, remaining: remaining.toString() });
        return { line, quantity: D(r.quantity) };
      });
      await this.ledger.post(tx, t, {
        type: 'TRANSFER_RECEIPT', reference: x.number, sourceType: 'stock_transfer', sourceId: id,
        lines: lines.map((l) => ({ productId: l.line.productId, warehouseId: x.destinationWarehouseId, quantity: l.quantity })),
      }, meta);
      for (const l of lines) await tx.stockTransferLine.update({ where: { id: l.line.id }, data: { receivedQuantity: { increment: l.quantity } } });
      const rest = await tx.stockTransferLine.findMany({ where: { transferId: id } });
      const complete = rest.every((l) => l.receivedQuantity.plus(l.returnedQuantity).gte(l.quantity));
      return this.done(tx, t, id, 'received', { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED', completedAt: complete ? new Date() : null }, meta);
    });
  }

  /** Goods that will not arrive go back to the source through the ledger. */
  returnRemaining(t: TenantContext, id: string, reason: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const x = await this.step(tx, t, id, ['DISPATCHED', 'PARTIALLY_RECEIVED'], 'source');
      const lines = x.stockTransferLines
        .map((l) => ({ line: l, quantity: l.quantity.minus(l.receivedQuantity).minus(l.returnedQuantity) }))
        .filter((l) => l.quantity.gt(0));
      await this.ledger.post(tx, t, {
        type: 'TRANSFER_RETURN', reason, reference: x.number, sourceType: 'stock_transfer', sourceId: id,
        lines: lines.map((l) => ({ productId: l.line.productId, warehouseId: x.sourceWarehouseId, quantity: l.quantity })),
      }, meta);
      for (const l of lines) await tx.stockTransferLine.update({ where: { id: l.line.id }, data: { returnedQuantity: { increment: l.quantity } } });
      return this.done(tx, t, id, 'closed', { status: 'CLOSED', decisionReason: reason, completedAt: new Date() }, meta);
    });
  }
}
