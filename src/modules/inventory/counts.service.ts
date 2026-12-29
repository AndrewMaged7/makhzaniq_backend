import { Injectable } from '@nestjs/common';
import { CountStatus, Prisma } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { D, ZERO } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { nextNumber } from '../../common/numbering';
import { skipTake } from '../../common/pagination';
import { assertWarehouseAccess, warehouseFilter } from '../../common/scope';
import { PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { assertNotSelfApproval } from './approval';
import { CountQuery, CreateCountDto, SaveCountDto } from './inventory.dto';
import { LedgerService } from './ledger.service';

const include = {
  warehouse: { select: { id: true, name: true } },
  stockCountLines: { include: { product: { select: { name: true, sku: true, barcode: true, unit: true } } }, orderBy: { product: { name: 'asc' } } },
} satisfies Prisma.StockCountInclude;
type Count = Prisma.StockCountGetPayload<{ include: typeof include }>;

/** Entering quantities never changes stock; only approval posts the variance. */
@Injectable()
export class CountsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  private manages(t: TenantContext) {
    return t.permissions.has('inventory.count.manage');
  }

  /** Counters only see sessions assigned to them. */
  private where(t: TenantContext): Prisma.StockCountWhereInput {
    return { organizationId: t.organizationId, warehouseId: warehouseFilter(t), ...(this.manages(t) ? {} : { assigneeIds: { has: t.membershipId } }) };
  }

  private view(t: TenantContext, c: Count) {
    // Blind count: the person counting does not see the expected figure.
    const blind = !this.manages(t) && c.status !== 'APPROVED';
    const counted = c.stockCountLines.filter((l) => l.countedQuantity !== null).length;
    return {
      id: c.id, number: c.number, status: c.status, warehouse: c.warehouse, notes: c.notes, decisionReason: c.decisionReason, assigneeMembershipIds: c.assigneeIds,
      createdAt: c.createdAt, startedAt: c.startedAt, submittedAt: c.submittedAt, completedAt: c.completedAt,
      progress: { counted, total: c.stockCountLines.length },
      lines: c.stockCountLines.map((l) => ({
        lineId: l.id, productId: l.productId, name: l.product.name, sku: l.product.sku, barcode: l.product.barcode, unit: l.product.unit,
        countedQuantity: l.countedQuantity, notes: l.notes,
        ...(blind || c.status === 'DRAFT' ? {} : { expectedQuantity: l.expectedQuantity, variance: l.countedQuantity === null ? null : l.countedQuantity.minus(l.expectedQuantity) }),
      })),
    };
  }

  async list(t: TenantContext, q: CountQuery) {
    const where: Prisma.StockCountWhereInput = { ...this.where(t), status: q.status, ...(q.warehouseId ? { warehouseId: warehouseFilter(t, q.warehouseId) } : {}) };
    const [rows, total] = await Promise.all([
      this.db.stockCount.findMany({ where, include, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.db.stockCount.count({ where }),
    ]);
    return new Paged(rows.map((r) => { const { lines, ...head } = this.view(t, r); return head; }), { page: q.page, limit: q.limit, total });
  }

  private async find(tx: Tx, t: TenantContext, id: string) {
    const c = await tx.stockCount.findFirst({ where: { id, ...this.where(t) }, include });
    if (!c) throw Errors.notFound();
    return c;
  }

  async get(t: TenantContext, id: string) {
    return this.view(t, await this.find(this.db, t, id));
  }

  private async step(tx: Tx, t: TenantContext, id: string, from: CountStatus[]) {
    await tx.$queryRaw`SELECT id FROM "StockCount" WHERE id = ${id}::uuid AND "organizationId" = ${t.organizationId}::uuid FOR UPDATE`;
    const c = await this.find(tx, t, id);
    if (!from.includes(c.status)) throw Errors.conflict('INVALID_STATE', `The count is ${c.status}`);
    return c;
  }

  private async finish(tx: Tx, t: TenantContext, id: string, action: string, data: Prisma.StockCountUpdateInput, meta: RequestMeta) {
    await tx.stockCount.update({ where: { id }, data });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: `count.${action}`, entity: 'stock_count', entityId: id }, meta, tx);
    return this.view(t, await this.find(tx, t, id));
  }

  async create(t: TenantContext, dto: CreateCountDto, meta: RequestMeta) {
    assertWarehouseAccess(t, dto.warehouseId);
    return this.db.$transaction(async (tx) => {
      const organizationId = t.organizationId;
      if (!(await tx.warehouse.findFirst({ where: { organizationId, id: dto.warehouseId, status: 'ACTIVE' } }))) throw Errors.notFound();
      const assignees = dto.assigneeMembershipIds ?? [];
      if ((await tx.membership.count({ where: { organizationId, id: { in: assignees }, status: 'ACTIVE' } })) !== assignees.length) {
        throw Errors.invalid('INVALID_ASSIGNEE', 'Assignees must be active members');
      }
      let productIds = dto.productIds ?? [];
      if (productIds.length) {
        if ((await tx.product.count({ where: { organizationId, id: { in: productIds } } })) !== productIds.length) throw Errors.invalid('INVALID_PRODUCT', 'Unknown product');
      } else {
        productIds = (await tx.inventoryBalance.findMany({ where: { organizationId, warehouseId: dto.warehouseId }, select: { productId: true } })).map((b) => b.productId);
      }
      if (!productIds.length) throw Errors.invalid('NOTHING_TO_COUNT', 'Choose at least one product');
      const c = await tx.stockCount.create({
        data: { organizationId, number: await nextNumber(tx, organizationId, 'CNT'), warehouseId: dto.warehouseId, assigneeIds: assignees, notes: dto.notes, createdById: t.userId },
      });
      await tx.stockCountLine.createMany({ data: productIds.map((productId) => ({ organizationId, countId: c.id, productId })) });
      await this.audit.log({ organizationId, actorUserId: t.userId, action: 'count.created', entity: 'stock_count', entityId: c.id }, meta, tx);
      return this.view(t, await this.find(tx, t, c.id));
    });
  }

  /** Snapshots the expected quantities at the moment counting begins. */
  start(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const c = await this.step(tx, t, id, ['DRAFT']);
      await this.ledger.lockProducts(tx, t.organizationId, c.stockCountLines.map((l) => l.productId));
      const balances = await tx.inventoryBalance.findMany({ where: { organizationId: t.organizationId, warehouseId: c.warehouseId } });
      for (const l of c.stockCountLines) {
        await tx.stockCountLine.update({ where: { id: l.id }, data: { expectedQuantity: balances.find((b) => b.productId === l.productId)?.onHand ?? ZERO } });
      }
      return this.finish(tx, t, id, 'started', { status: 'IN_PROGRESS', startedAt: new Date() }, meta);
    });
  }

  save(t: TenantContext, id: string, dto: SaveCountDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const c = await this.step(tx, t, id, ['IN_PROGRESS']);
      for (const l of dto.lines) {
        const done = await tx.stockCountLine.updateMany({ where: { id: l.lineId, countId: id }, data: { countedQuantity: D(l.countedQuantity), notes: l.notes } });
        if (!done.count) throw Errors.invalid('INVALID_LINE', 'This line is not part of the count');
      }
      if (!dto.submit) return this.view(t, await this.find(tx, t, id));
      if (await tx.stockCountLine.count({ where: { countId: id, countedQuantity: null } })) {
        throw Errors.invalid('COUNT_INCOMPLETE', 'Count every line before submitting');
      }
      await this.notifications.emit({ organizationId: t.organizationId, type: 'APPROVAL_REQUEST', title: 'Stock count awaiting review', body: c.number, eventKey: `cnt:${id}:${Date.now()}`, resourceType: 'stock_count', resourceId: id, permission: 'inventory.count.manage', warehouseIds: [c.warehouseId], excludeUserId: t.userId }, tx);
      return this.finish(tx, t, id, 'submitted', { status: 'SUBMITTED', submittedAt: new Date(), decidedById: null }, meta);
    });
  }

  approve(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const c = await this.step(tx, t, id, ['SUBMITTED']);
      await assertNotSelfApproval(tx, t, c.createdById, 'inventory.count.manage');
      const lines = c.stockCountLines
        .map((l) => ({ productId: l.productId, warehouseId: c.warehouseId, quantity: l.countedQuantity!.minus(l.expectedQuantity) }))
        .filter((l) => !l.quantity.isZero());
      // The variance (not the counted total) is applied, so movements made during the count are preserved.
      const posted = lines.length ? await this.ledger.post(tx, t, { type: 'COUNT', reference: c.number, sourceType: 'stock_count', sourceId: id, lines }, meta) : null;
      return this.finish(tx, t, id, 'approved', { status: 'APPROVED', decidedById: t.userId, completedAt: new Date(), transactionId: posted?.id }, meta);
    });
  }

  reject(t: TenantContext, id: string, reason: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['SUBMITTED']);
      return this.finish(tx, t, id, 'rejected', { status: 'IN_PROGRESS', decisionReason: reason, decidedById: t.userId }, meta);
    });
  }

  cancel(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.step(tx, t, id, ['DRAFT', 'IN_PROGRESS', 'SUBMITTED']);
      return this.finish(tx, t, id, 'cancelled', { status: 'CANCELLED', completedAt: new Date() }, meta);
    });
  }
}
