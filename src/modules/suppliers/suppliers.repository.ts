import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

const include = { _count: { select: { productSuppliers: true, purchaseOrders: true } } } satisfies Prisma.SupplierInclude;

@Injectable()
export class SuppliersRepository {
  constructor(private readonly db: PrismaService) {}

  page(where: Prisma.SupplierWhereInput, orderBy: Prisma.SupplierOrderByWithRelationInput[], skip: number, take: number) {
    return Promise.all([this.db.supplier.findMany({ where, orderBy, skip, take, include }), this.db.supplier.count({ where })]);
  }
  find(organizationId: string, id: string) {
    return this.db.supplier.findFirst({ where: { id, organizationId }, include });
  }
  create(data: Prisma.SupplierUncheckedCreateInput) {
    return this.db.supplier.create({ data });
  }
  update(id: string, data: Prisma.SupplierUpdateInput) {
    return this.db.supplier.update({ where: { id }, data });
  }
  products(organizationId: string, supplierId: string) {
    return this.db.productSupplier.findMany({ where: { organizationId, supplierId }, include: { product: { select: { id: true, name: true, sku: true } } } });
  }
  orders(where: Prisma.PurchaseOrderWhereInput, skip: number, take: number) {
    return Promise.all([
      this.db.purchaseOrder.findMany({ where, skip, take, orderBy: { orderDate: 'desc' }, select: { id: true, number: true, status: true, total: true, currency: true, orderDate: true } }),
      this.db.purchaseOrder.count({ where }),
      this.db.purchaseOrder.aggregate({ where: { AND: [where, { status: { in: ['PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'] } }] }, _sum: { total: true } }),
    ]);
  }
}
