import { Injectable } from '@nestjs/common';
import { TenantContext } from '../../common/context';
import { warehouseFilter } from '../../common/scope';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class ApprovalsService {
  constructor(private readonly db: PrismaService) {}

  /** Only request types the caller may decide, within their warehouses. */
  async pending(t: TenantContext, warehouseId?: string) {
    const organizationId = t.organizationId;
    const scope = warehouseFilter(t, warehouseId);
    const can = (p: Parameters<typeof t.permissions.has>[0]) => t.permissions.has(p);
    const [transfers, adjustments, counts, orders] = await Promise.all([
      can('inventory.transfer.approve') ? this.db.stockTransfer.findMany({ where: { organizationId, status: 'PENDING_APPROVAL', sourceWarehouseId: scope }, take: 100 }) : [],
      can('inventory.adjust.approve') ? this.db.stockAdjustment.findMany({ where: { organizationId, status: 'PENDING', warehouseId: scope }, take: 100 }) : [],
      can('inventory.count.manage') ? this.db.stockCount.findMany({ where: { organizationId, status: 'SUBMITTED', warehouseId: scope }, take: 100 }) : [],
      can('purchase_order.approve') ? this.db.purchaseOrder.findMany({ where: { organizationId, status: 'SUBMITTED', warehouseId: scope }, take: 100 }) : [],
    ]);
    const all = [
      ...transfers.map((x) => ({ type: 'TRANSFER', id: x.id, number: x.number, requestedById: x.requestedById, createdAt: x.createdAt })),
      ...adjustments.map((x) => ({ type: 'ADJUSTMENT', id: x.id, number: x.number, requestedById: x.requestedById, createdAt: x.createdAt })),
      ...counts.map((x) => ({ type: 'STOCK_COUNT', id: x.id, number: x.number, requestedById: x.createdById, createdAt: x.createdAt })),
      ...orders.map((x) => ({ type: 'PURCHASE_ORDER', id: x.id, number: x.number, requestedById: x.createdById, createdAt: x.createdAt })),
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const users = await this.db.user.findMany({ where: { id: { in: all.map((a) => a.requestedById) } }, select: { id: true, name: true } });
    return all.map(({ requestedById, ...a }) => ({ ...a, requestedBy: users.find((u) => u.id === requestedById)?.name }));
  }
}
