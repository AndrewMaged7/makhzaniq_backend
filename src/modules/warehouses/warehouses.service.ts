import { Injectable } from '@nestjs/common';
import { LocationType, Prisma } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { D, sum } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains, orderBy, skipTake } from '../../common/pagination';
import { assertWarehouseAccess } from '../../common/scope';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BillingLimits } from '../billing/limits.service';
import { CreateLocationDto, CreateWarehouseDto, LocationQuery, LOCATION_TYPES, UpdateLocationDto, UpdateWarehouseDto, WarehouseQuery } from './warehouses.dto';
import { WarehousesRepository } from './warehouses.repository';

const rank = (t: LocationType) => LOCATION_TYPES.indexOf(t);

@Injectable()
export class WarehousesService {
  constructor(
    private readonly db: PrismaService,
    private readonly repo: WarehousesRepository,
    private readonly audit: AuditService,
    private readonly limits: BillingLimits,
  ) {}

  private view(w: NonNullable<Awaited<ReturnType<WarehousesRepository['find']>>>) {
    const { manager, organizationId, ...rest } = w;
    return { ...rest, manager: manager ? { membershipId: manager.id, name: manager.user.name } : null };
  }

  private async get(t: TenantContext, id: string, tx?: Tx) {
    assertWarehouseAccess(t, id);
    const w = await this.repo.find(t.organizationId, id, tx);
    if (!w) throw Errors.notFound();
    return w;
  }

  private async checkManager(t: TenantContext, membershipId: string | undefined, tx: Tx) {
    if (!membershipId) return;
    const m = await tx.membership.findFirst({ where: { id: membershipId, organizationId: t.organizationId, status: 'ACTIVE' } });
    if (!m) throw Errors.invalid('INVALID_MANAGER', 'The manager must be an active member of this organization');
  }

  async list(t: TenantContext, q: WarehouseQuery) {
    const where: Prisma.WarehouseWhereInput = {
      organizationId: t.organizationId,
      id: t.warehouseIds ? { in: t.warehouseIds } : undefined,
      status: q.status ?? { not: 'ARCHIVED' },
      ...(q.search ? { OR: [{ name: contains(q.search) }, { code: contains(q.search) }] } : {}),
    };
    const { skip, take } = skipTake(q);
    const [rows, total] = await this.repo.page(where, orderBy(q, ['name', 'code', 'createdAt'], 'name', 'asc'), skip, take);
    const totals = await this.repo.stockTotals(t.organizationId, rows.map((r) => r.id));
    return new Paged(
      rows.map((w) => {
        const s = totals.find((x) => x.warehouseId === w.id);
        return { ...this.view(w), productCount: s?._count.productId ?? 0, totalQuantity: s?._sum.onHand ?? D(0) };
      }),
      { page: q.page, limit: q.limit, total },
    );
  }

  async details(t: TenantContext, id: string) {
    const w = await this.get(t, id);
    const [totals, assigned, movements] = await Promise.all([
      this.repo.stockTotals(t.organizationId, [id]),
      this.db.membershipWarehouse.findMany({ where: { organizationId: t.organizationId, warehouseId: id, membership: { status: 'ACTIVE' } }, include: { membership: { include: { user: { select: { name: true } }, role: { select: { name: true } } } } } }),
      this.db.inventoryTransactionLine.findMany({ where: { organizationId: t.organizationId, warehouseId: id }, include: { transaction: { select: { number: true, type: true, occurredAt: true } } }, orderBy: { transaction: { occurredAt: 'desc' } }, take: 20 }),
    ]);
    return {
      ...this.view(w),
      productCount: totals[0]?._count.productId ?? 0,
      totalQuantity: totals[0]?._sum.onHand ?? D(0),
      employees: assigned.map((a) => ({ membershipId: a.membershipId, name: a.membership.user.name, role: a.membership.role.name })),
      recentMovements: movements.map((m) => ({ transactionId: m.transactionId, number: m.transaction.number, type: m.transaction.type, occurredAt: m.transaction.occurredAt, productName: m.productName, quantity: m.quantity })),
    };
  }

  async create(t: TenantContext, dto: CreateWarehouseDto, meta: RequestMeta) {
    // A scoped role could not see what it creates, so creation needs organization-wide access.
    if (t.warehouseIds) throw Errors.forbidden('Creating warehouses requires access to all warehouses');
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      await this.limits.assertCanAdd(t.organizationId, 'warehouses', tx);
      await this.checkManager(t, dto.managerMembershipId, tx);
      const w = await tx.warehouse.create({ data: { ...dto, code: dto.code.toUpperCase(), organizationId: t.organizationId } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'warehouse.created', entity: 'warehouse', entityId: w.id }, meta, tx);
      return this.view((await this.repo.find(t.organizationId, w.id, tx))!);
    });
  }

  async update(t: TenantContext, id: string, dto: UpdateWarehouseDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const before = await this.get(t, id, tx);
      if (before.status === 'ARCHIVED') throw Errors.conflict('WAREHOUSE_ARCHIVED', 'Archived warehouses cannot be edited');
      await this.checkManager(t, dto.managerMembershipId, tx);
      const { version, code, ...data } = dto;
      const updated = await tx.warehouse.updateMany({
        where: { id, organizationId: t.organizationId, version },
        data: { ...data, code: code?.toUpperCase(), version: { increment: 1 } },
      });
      if (!updated.count) throw Errors.conflict('STALE_UPDATE', 'The warehouse was changed by someone else, reload it');
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'warehouse.updated', entity: 'warehouse', entityId: id, metadata: { fields: Object.keys(data) } }, meta, tx);
      return this.view((await this.repo.find(t.organizationId, id, tx))!);
    });
  }

  /** Controlled closure: only an empty warehouse with no open work can be archived. History is kept. */
  async archive(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.get(t, id, tx);
      // Blocks concurrent stock postings, which lock this row in share mode.
      await tx.$queryRaw`SELECT id FROM "Warehouse" WHERE id = ${id}::uuid FOR UPDATE`;
      const open = await this.repo.openWork(t.organizationId, id, tx);
      if (Object.values(open).some(Boolean)) throw Errors.conflict('WAREHOUSE_NOT_EMPTY', 'Clear stock and finish open operations first', open);
      await tx.warehouse.update({ where: { id }, data: { status: 'ARCHIVED' } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'warehouse.archived', entity: 'warehouse', entityId: id }, meta, tx);
      return { id, status: 'ARCHIVED' };
    });
  }

  // ───── locations ─────
  private nodes(rows: Awaited<ReturnType<WarehousesRepository['locations']>>) {
    return rows.map((l) => ({
      id: l.id, parentId: l.parentId, type: l.type, name: l.name, code: l.code, capacity: l.capacity, status: l.status,
      occupancy: sum(l.locationBalances.map((b) => b.quantity)),
      products: l.locationBalances.map((b) => ({ productId: b.productId, name: b.product.name, sku: b.product.sku, quantity: b.quantity })),
    }));
  }

  async locations(t: TenantContext, warehouseId: string, q: LocationQuery) {
    await this.get(t, warehouseId);
    const s = q.search?.toLowerCase();
    return this.nodes(await this.repo.locations(t.organizationId, warehouseId)).filter(
      (l) => (!q.parentId || l.parentId === q.parentId) && (!s || l.name.toLowerCase().includes(s) || l.code.toLowerCase().includes(s)),
    );
  }

  async location(t: TenantContext, warehouseId: string, id: string) {
    await this.get(t, warehouseId);
    const all = this.nodes(await this.repo.locations(t.organizationId, warehouseId));
    const node = all.find((l) => l.id === id);
    if (!node) throw Errors.notFound();
    const path: { id: string; name: string; type: string }[] = [];
    for (let p = node.parentId; p; ) {
      const parent = all.find((l) => l.id === p)!;
      path.unshift({ id: parent.id, name: parent.name, type: parent.type });
      p = parent.parentId;
    }
    const activity = await this.db.inventoryTransactionLine.findMany({
      where: { organizationId: t.organizationId, warehouseId, locationId: id },
      include: { transaction: { select: { number: true, type: true, occurredAt: true } } },
      orderBy: { transaction: { occurredAt: 'desc' } }, take: 20,
    });
    return { ...node, path, activity: activity.map((a) => ({ ...a.transaction, productName: a.productName, quantity: a.quantity })) };
  }

  /** Strictly increasing types down the tree (Zone > Aisle > Rack > Shelf > Bin) make cycles impossible. */
  private async checkParent(t: TenantContext, warehouseId: string, type: LocationType, parentId: string | null | undefined, tx: Tx) {
    if (!parentId) return;
    const parent = await tx.warehouseLocation.findFirst({ where: { id: parentId, warehouseId, organizationId: t.organizationId } });
    if (!parent) throw Errors.invalid('INVALID_PARENT', 'The parent location must be in the same warehouse');
    if (rank(parent.type) >= rank(type)) throw Errors.invalid('INVALID_HIERARCHY', `A ${type} cannot be placed under a ${parent.type}`);
  }

  async createLocation(t: TenantContext, warehouseId: string, dto: CreateLocationDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.get(t, warehouseId, tx);
      await this.checkParent(t, warehouseId, dto.type, dto.parentId, tx);
      const l = await tx.warehouseLocation.create({ data: { ...dto, capacity: dto.capacity === undefined ? undefined : D(dto.capacity), organizationId: t.organizationId, warehouseId } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'location.created', entity: 'location', entityId: l.id }, meta, tx);
      return l;
    });
  }

  async updateLocation(t: TenantContext, warehouseId: string, id: string, dto: UpdateLocationDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await this.get(t, warehouseId, tx);
      const l = await tx.warehouseLocation.findFirst({ where: { id, warehouseId, organizationId: t.organizationId } });
      if (!l) throw Errors.notFound();
      await this.checkParent(t, warehouseId, l.type, dto.parentId, tx);
      if (dto.status === 'INACTIVE' && (await tx.locationBalance.count({ where: { locationId: id, quantity: { gt: 0 } } }))) {
        throw Errors.conflict('LOCATION_NOT_EMPTY', 'Move the stock out of this location first');
      }
      const updated = await tx.warehouseLocation.update({ where: { id }, data: { ...dto, capacity: dto.capacity === undefined ? undefined : D(dto.capacity) } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'location.updated', entity: 'location', entityId: id }, meta, tx);
      return updated;
    });
  }
}
