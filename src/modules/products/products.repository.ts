import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../database/prisma.service';

@Injectable()
export class ProductsRepository {
  constructor(private readonly db: PrismaService) {}

  private include(warehouseId: string | { in: string[] } | undefined) {
    return {
      category: { select: { id: true, name: true } },
      inventoryBalances: { where: { warehouseId }, include: { warehouse: { select: { name: true, code: true } } } },
      productSuppliers: { include: { supplier: { select: { id: true, name: true } } } },
    } satisfies Prisma.ProductInclude;
  }

  page(where: Prisma.ProductWhereInput, orderBy: Prisma.ProductOrderByWithRelationInput[], skip: number, take: number, warehouse: any) {
    return Promise.all([this.db.product.findMany({ where, orderBy, skip, take, include: this.include(warehouse) }), this.db.product.count({ where })]);
  }

  find(where: Prisma.ProductWhereInput, warehouse: any, tx: Tx = this.db) {
    return tx.product.findFirst({ where, include: this.include(warehouse) });
  }

  movements(organizationId: string, productId: string, warehouseId: any) {
    return this.db.inventoryTransactionLine.findMany({
      where: { organizationId, productId, warehouseId },
      include: { transaction: { select: { number: true, type: true, occurredAt: true } }, warehouse: { select: { name: true } } },
      orderBy: { transaction: { occurredAt: 'desc' } },
      take: 20,
    });
  }

  async hasHistory(organizationId: string, productId: string, tx: Tx) {
    const where = { organizationId, productId };
    return (
      (await tx.inventoryTransactionLine.count({ where })) +
      (await tx.purchaseOrderLine.count({ where })) +
      (await tx.stockTransferLine.count({ where })) +
      (await tx.stockCountLine.count({ where })) +
      (await tx.stockAdjustment.count({ where }))
    ) > 0;
  }
}
