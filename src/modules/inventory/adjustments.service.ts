import { Injectable } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { D } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { nextNumber } from '../../common/numbering';
import { skipTake } from '../../common/pagination';
import { assertWarehouseAccess, warehouseFilter } from '../../common/scope';
import { PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { readSettings } from '../organizations/settings';
import { assertNotSelfApproval } from './approval';
import { AdjustmentDto, AdjustmentQuery } from './inventory.dto';
import { LedgerService } from './ledger.service';

@Injectable()
export class AdjustmentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  async list(t: TenantContext, q: AdjustmentQuery) {
    const where = { organizationId: t.organizationId, status: q.status, warehouseId: warehouseFilter(t, q.warehouseId) };
    const [rows, total] = await Promise.all([
      this.db.stockAdjustment.findMany({ where, include: { product: { select: { name: true, sku: true } }, warehouse: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.db.stockAdjustment.count({ where }),
    ]);
    return new Paged(rows, { page: q.page, limit: q.limit, total });
  }

  private async post(tx: Tx, t: TenantContext, id: string, meta: RequestMeta) {
    const a = await tx.stockAdjustment.findUniqueOrThrow({ where: { id } });
    const posted = await this.ledger.post(tx, t, {
      type: 'ADJUSTMENT', reason: a.reason, notes: a.notes ?? undefined, sourceType: 'stock_adjustment', sourceId: a.id,
      lines: [{ productId: a.productId, warehouseId: a.warehouseId, locationId: a.locationId, quantity: a.quantity }],
    }, meta);
    await tx.stockAdjustment.update({ where: { id }, data: { status: 'POSTED', decidedById: t.userId, transactionId: posted.id } });
    return posted;
  }

  async create(t: TenantContext, dto: AdjustmentDto, meta: RequestMeta) {
    assertWarehouseAccess(t, dto.warehouseId);
    return this.db.$transaction(async (tx) => {
      const where = { organizationId: t.organizationId };
      if (!(await tx.warehouse.findFirst({ where: { ...where, id: dto.warehouseId, status: 'ACTIVE' } }))) throw Errors.notFound();
      if (!(await tx.product.findFirst({ where: { ...where, id: dto.productId } }))) throw Errors.invalid('INVALID_PRODUCT', 'Unknown product');
      if (dto.locationId && !(await tx.warehouseLocation.findFirst({ where: { ...where, id: dto.locationId, warehouseId: dto.warehouseId } }))) {
        throw Errors.invalid('INVALID_LOCATION', 'Unknown location for this warehouse');
      }
      const a = await tx.stockAdjustment.create({
        data: { ...where, number: await nextNumber(tx, t.organizationId, 'ADJ'), warehouseId: dto.warehouseId, productId: dto.productId, locationId: dto.locationId, quantity: D(dto.quantity), reason: dto.reason, notes: dto.notes, requestedById: t.userId },
      });
      await this.audit.log({ ...where, actorUserId: t.userId, action: 'adjustment.created', entity: 'stock_adjustment', entityId: a.id, metadata: { quantity: dto.quantity, reason: dto.reason } }, meta, tx);
      const settings = readSettings((await tx.organization.findUniqueOrThrow({ where: { id: t.organizationId } })).settings);
      if (!settings.requireAdjustmentApproval) {
        const posted = await this.post(tx, t, a.id, meta);
        return { id: a.id, number: a.number, status: 'POSTED', quantity: a.quantity, balances: posted.balances };
      }
      await this.notifications.emit({ ...where, type: 'APPROVAL_REQUEST', title: 'Adjustment awaiting approval', body: `${a.number}: ${a.reason}`, eventKey: `adj:${a.id}`, resourceType: 'stock_adjustment', resourceId: a.id, permission: 'inventory.adjust.approve', warehouseIds: [a.warehouseId], excludeUserId: t.userId }, tx);
      return { id: a.id, number: a.number, status: a.status, quantity: a.quantity };
    });
  }

  private async pending(tx: Tx, t: TenantContext, id: string) {
    // Row lock: two approvers cannot both post it.
    await tx.$queryRaw`SELECT id FROM "StockAdjustment" WHERE id = ${id}::uuid AND "organizationId" = ${t.organizationId}::uuid FOR UPDATE`;
    const a = await tx.stockAdjustment.findFirst({ where: { id, organizationId: t.organizationId } });
    if (!a) throw Errors.notFound();
    assertWarehouseAccess(t, a.warehouseId);
    if (a.status !== 'PENDING') throw Errors.conflict('INVALID_STATE', `The adjustment is ${a.status}`);
    return a;
  }

  async approve(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const a = await this.pending(tx, t, id);
      await assertNotSelfApproval(tx, t, a.requestedById, 'inventory.adjust.approve');
      const posted = await this.post(tx, t, id, meta);
      return { id, status: 'POSTED', balances: posted.balances };
    });
  }

  async decline(t: TenantContext, id: string, status: 'REJECTED' | 'CANCELLED', reason: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const a = await this.pending(tx, t, id);
      if (status === 'CANCELLED' && a.requestedById !== t.userId) throw Errors.forbidden('Only the requester can cancel');
      await tx.stockAdjustment.update({ where: { id }, data: { status, decidedById: t.userId, decisionReason: reason } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: `adjustment.${status.toLowerCase()}`, entity: 'stock_adjustment', entityId: id }, meta, tx);
      return { id, status };
    });
  }
}
