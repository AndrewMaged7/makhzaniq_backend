import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { endOfRange } from '../../common/dates';
import { D, ZERO } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains, skipTake } from '../../common/pagination';
import { assertWarehouseAccess, warehouseFilter } from '../../common/scope';
import { PrismaService } from '../../database/prisma.service';
import { JobsService } from '../../jobs/jobs.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { OverviewQuery, RelocateDto, StockInDto, StockOutDto, TransactionQuery } from './inventory.dto';
import { InventoryRepository } from './inventory.repository';
import { LedgerService } from './ledger.service';

const REVERSIBLE = ['OPENING', 'STOCK_IN', 'STOCK_OUT'];

@Injectable()
export class InventoryService implements OnModuleInit {
  constructor(
    private readonly db: PrismaService,
    private readonly repo: InventoryRepository,
    private readonly ledger: LedgerService,
    private readonly jobs: JobsService,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  onModuleInit() {
    this.jobs.schedule(3_600_000, () => this.lowStockCheck());
  }

  /** One reminder per warehouse per day, also covering thresholds raised after the last movement. */
  async lowStockCheck() {
    const rows = await this.db.$queryRaw<{ organizationId: string; warehouseId: string; name: string }[]>`
      SELECT DISTINCT b."organizationId", b."warehouseId", w.name FROM "InventoryBalance" b
      JOIN "Product" p ON p.id = b."productId" AND p.status = 'ACTIVE'
      JOIN "Warehouse" w ON w.id = b."warehouseId" AND w.status = 'ACTIVE'
      JOIN "Organization" o ON o.id = b."organizationId" AND o.status = 'ACTIVE'
      WHERE COALESCE(b."minStock", p."minStock") > 0 AND b."onHand" - b.reserved <= COALESCE(b."minStock", p."minStock")`;
    const day = new Date().toISOString().slice(0, 10);
    for (const r of rows) {
      await this.notifications.emit({
        organizationId: r.organizationId, type: 'LOW_STOCK', title: `Products below minimum stock in ${r.name}`, body: 'Open the low stock report to review them.',
        eventKey: `low-daily:${day}:${r.warehouseId}`, permission: 'product.update', warehouseIds: [r.warehouseId],
      });
    }
  }

  async overview(t: TenantContext, q: OverviewQuery) {
    if (q.warehouseId) assertWarehouseAccess(t, q.warehouseId);
    const { skip, take } = skipTake(q);
    const { rows, total } = await this.repo.overview(t.organizationId, {
      warehouseIds: q.warehouseId ? [q.warehouseId] : t.warehouseIds, categoryId: q.categoryId, search: q.search, status: q.status, skip, take,
    });
    const located = await this.repo.locations(t.organizationId, rows);
    return new Paged(
      rows.map((r) => ({
        ...r,
        locations: located.filter((l) => l.productId === r.productId && l.location.warehouseId === r.warehouseId).map((l) => ({ locationId: l.locationId, code: l.location.code, name: l.location.name, quantity: l.quantity })),
      })),
      { page: q.page, limit: q.limit, total },
    );
  }

  private occurred(value?: string) {
    if (!value) return undefined;
    const d = new Date(value);
    if (d.getTime() > Date.now() + 5 * 60_000) throw Errors.invalid('FUTURE_DATE', 'The date cannot be in the future');
    return d;
  }

  async stockIn(t: TenantContext, dto: StockInDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      if (dto.supplierId && !(await tx.supplier.findFirst({ where: { id: dto.supplierId, organizationId: t.organizationId } }))) {
        throw Errors.invalid('INVALID_SUPPLIER', 'Unknown supplier');
      }
      return this.ledger.post(tx, t, {
        type: 'STOCK_IN', reference: dto.reference, notes: dto.notes, supplierId: dto.supplierId, occurredAt: this.occurred(dto.occurredAt),
        lines: dto.lines.map((l) => ({ productId: l.productId, warehouseId: dto.warehouseId, locationId: l.locationId, quantity: D(l.quantity), unitCost: l.unitCost === undefined ? undefined : D(l.unitCost) })),
      }, meta);
    });
  }

  async stockOut(t: TenantContext, dto: StockOutDto, meta: RequestMeta) {
    return this.db.$transaction((tx) =>
      this.ledger.post(tx, t, {
        type: 'STOCK_OUT', reference: dto.reference, reason: dto.reason, notes: dto.notes, occurredAt: this.occurred(dto.occurredAt),
        lines: dto.lines.map((l) => ({ productId: l.productId, warehouseId: dto.warehouseId, locationId: l.locationId, quantity: D(l.quantity).negated() })),
      }, meta),
    );
  }

  async relocate(t: TenantContext, dto: RelocateDto, meta: RequestMeta) {
    if ((dto.fromLocationId ?? null) === (dto.toLocationId ?? null)) throw Errors.invalid('SAME_LOCATION', 'Choose two different locations');
    return this.db.$transaction(async (tx) => {
      assertWarehouseAccess(t, dto.warehouseId);
      await this.ledger.lockProducts(tx, t.organizationId, [dto.productId]);
      const quantity = D(dto.quantity);
      if (!dto.fromLocationId) {
        const balance = await tx.inventoryBalance.findUnique({ where: { warehouseId_productId: { warehouseId: dto.warehouseId, productId: dto.productId } } });
        const located = await tx.locationBalance.aggregate({ where: { organizationId: t.organizationId, productId: dto.productId, location: { warehouseId: dto.warehouseId } }, _sum: { quantity: true } });
        if ((balance?.onHand ?? ZERO).minus(located._sum.quantity ?? ZERO).lt(quantity)) throw Errors.conflict('INSUFFICIENT_STOCK', 'Not enough unlocated stock');
      }
      return this.ledger.post(tx, t, {
        type: 'RELOCATION',
        lines: [
          { productId: dto.productId, warehouseId: dto.warehouseId, locationId: dto.fromLocationId, quantity: quantity.negated() },
          { productId: dto.productId, warehouseId: dto.warehouseId, locationId: dto.toLocationId, quantity },
        ],
      }, meta);
    });
  }

  /** Posted history is never edited: a mistake is cancelled by an opposite transaction. */
  async reverse(t: TenantContext, id: string, reason: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const original = await tx.inventoryTransaction.findFirst({ where: { id, organizationId: t.organizationId }, include: { inventoryTransactionLines: true, reversals: true } });
      if (!original) throw Errors.notFound();
      assertWarehouseAccess(t, ...original.inventoryTransactionLines.map((l) => l.warehouseId));
      if (!REVERSIBLE.includes(original.type)) throw Errors.conflict('NOT_REVERSIBLE', 'Use the workflow that created this transaction');
      if (original.reversals.length) throw Errors.conflict('ALREADY_REVERSED', 'This transaction was already reversed');
      const incoming = original.type !== 'STOCK_OUT';
      return this.ledger.post(tx, t, {
        type: 'REVERSAL', reason, reversalOfId: id, reference: original.number,
        lines: original.inventoryTransactionLines.map((l) => ({
          productId: l.productId, warehouseId: l.warehouseId, locationId: l.locationId, quantity: l.quantity.negated(),
          unitCost: incoming ? l.unitCost : undefined,
        })),
      }, meta);
    });
  }

  private view(t: TenantContext, tx: any, names: { id: string; name: string }[]) {
    const costs = t.permissions.has('report.view');
    return {
      id: tx.id, number: tx.number, type: tx.type, status: tx.reversals?.length ? 'REVERSED' : 'POSTED', reference: tx.reference, reason: tx.reason, notes: tx.notes,
      occurredAt: tx.occurredAt, createdAt: tx.createdAt, sourceType: tx.sourceType, sourceId: tx.sourceId, reversalOfId: tx.reversalOfId,
      actor: names.find((n) => n.id === tx.createdById) ?? null,
      lines: tx.inventoryTransactionLines.map((l: any) => ({
        productId: l.productId, productName: l.productName, sku: l.sku, warehouseId: l.warehouseId, warehouseName: l.warehouse.name,
        locationCode: l.location?.code ?? null, quantity: l.quantity, ...(costs ? { unitCost: l.unitCost } : {}),
      })),
    };
  }

  async transactions(t: TenantContext, q: TransactionQuery) {
    const lineWhere: Prisma.InventoryTransactionLineWhereInput = { warehouseId: warehouseFilter(t, q.warehouseId), productId: q.productId };
    const where: Prisma.InventoryTransactionWhereInput = {
      organizationId: t.organizationId,
      type: q.type,
      occurredAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOfRange(q.to) : undefined },
      inventoryTransactionLines: { some: lineWhere },
      ...(q.search ? { OR: [{ number: contains(q.search) }, { reference: contains(q.search) }] } : {}),
    };
    const { skip, take } = skipTake(q);
    const [rows, total] = await this.repo.transactions(where, lineWhere, skip, take);
    const names = await this.repo.userNames(rows.map((r) => r.createdById));
    return new Paged(rows.map((r) => this.view(t, r, names)), { page: q.page, limit: q.limit, total });
  }

  async transaction(t: TenantContext, id: string) {
    const scope = warehouseFilter(t);
    const row = await this.db.inventoryTransaction.findFirst({
      where: { id, organizationId: t.organizationId, inventoryTransactionLines: { some: { warehouseId: scope } } },
      include: { reversals: { select: { id: true } }, inventoryTransactionLines: { where: { warehouseId: scope }, include: { warehouse: { select: { name: true } }, location: { select: { code: true } } } } },
    });
    if (!row) throw Errors.notFound();
    const canReverse = REVERSIBLE.includes(row.type) && !row.reversals.length && t.permissions.has('inventory.adjust.approve');
    return { ...this.view(t, row, await this.repo.userNames([row.createdById])), allowedActions: canReverse ? ['reverse'] : [] };
  }

  /** Verifies that balances equal the sum of the ledger. Any row returned is a data-integrity incident. */
  async reconcile(t: TenantContext) {
    assertWarehouseAccess(t);
    const mismatches = await this.db.$queryRaw<any[]>`
      SELECT b."warehouseId", b."productId", b."onHand", COALESCE(l.total, 0) AS "ledgerTotal"
      FROM "InventoryBalance" b
      LEFT JOIN (SELECT "warehouseId", "productId", SUM(quantity) AS total FROM "InventoryTransactionLine" WHERE "organizationId" = ${t.organizationId}::uuid GROUP BY 1, 2) l
        ON l."warehouseId" = b."warehouseId" AND l."productId" = b."productId"
      WHERE b."organizationId" = ${t.organizationId}::uuid AND b."onHand" <> COALESCE(l.total, 0)
      ${t.warehouseIds ? Prisma.sql`AND b."warehouseId" = ANY(${t.warehouseIds}::uuid[])` : Prisma.empty}`;
    return { consistent: mismatches.length === 0, mismatches };
  }
}
