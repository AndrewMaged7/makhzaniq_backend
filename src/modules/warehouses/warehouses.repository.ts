import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../database/prisma.service';

@Injectable()
export class WarehousesRepository {
  constructor(private readonly db: PrismaService) {}

  find(organizationId: string, id: string, tx: Tx = this.db) {
    return tx.warehouse.findFirst({ where: { id, organizationId }, include: { manager: { select: { id: true, user: { select: { name: true } } } } } });
  }

  page(where: Prisma.WarehouseWhereInput, orderBy: Prisma.WarehouseOrderByWithRelationInput[], skip: number, take: number) {
    return Promise.all([
      this.db.warehouse.findMany({ where, orderBy, skip, take, include: { manager: { select: { id: true, user: { select: { name: true } } } } } }),
      this.db.warehouse.count({ where }),
    ]);
  }

  stockTotals(organizationId: string, warehouseIds: string[]) {
    return this.db.inventoryBalance.groupBy({
      by: ['warehouseId'],
      where: { organizationId, warehouseId: { in: warehouseIds }, onHand: { not: 0 } },
      _count: { productId: true },
      _sum: { onHand: true },
    });
  }

  locations(organizationId: string, warehouseId: string) {
    return this.db.warehouseLocation.findMany({
      where: { organizationId, warehouseId },
      orderBy: { code: 'asc' },
      include: { locationBalances: { where: { quantity: { gt: 0 } }, include: { product: { select: { name: true, sku: true } } } } },
    });
  }

  /** Anything that makes closing a warehouse unsafe. */
  async openWork(organizationId: string, warehouseId: string, tx: Tx) {
    const [stock, transfers, counts, adjustments, orders] = await Promise.all([
      tx.inventoryBalance.count({ where: { organizationId, warehouseId, OR: [{ onHand: { not: 0 } }, { reserved: { not: 0 } }] } }),
      tx.stockTransfer.count({ where: { organizationId, OR: [{ sourceWarehouseId: warehouseId }, { destinationWarehouseId: warehouseId }], status: { in: ['PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED'] } } }),
      tx.stockCount.count({ where: { organizationId, warehouseId, status: { in: ['DRAFT', 'IN_PROGRESS', 'SUBMITTED'] } } }),
      tx.stockAdjustment.count({ where: { organizationId, warehouseId, status: 'PENDING' } }),
      tx.purchaseOrder.count({ where: { organizationId, warehouseId, status: { in: ['DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED'] } } }),
    ]);
    return { stockRows: stock, openTransfers: transfers, openCounts: counts, pendingAdjustments: adjustments, openPurchaseOrders: orders };
  }
}
