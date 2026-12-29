import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../database/prisma.service';

export const poInclude = {
  supplier: { select: { id: true, name: true } },
  warehouse: { select: { id: true, name: true } },
  purchaseOrderLines: { orderBy: { productName: 'asc' } },
  goodsReceipts: { orderBy: { createdAt: 'desc' } },
} satisfies Prisma.PurchaseOrderInclude;
export type Po = Prisma.PurchaseOrderGetPayload<{ include: typeof poInclude }>;

@Injectable()
export class PurchasingRepository {
  constructor(private readonly db: PrismaService) {}

  page(where: Prisma.PurchaseOrderWhereInput, orderBy: Prisma.PurchaseOrderOrderByWithRelationInput[], skip: number, take: number) {
    return Promise.all([this.db.purchaseOrder.findMany({ where, orderBy, skip, take, include: poInclude }), this.db.purchaseOrder.count({ where })]);
  }

  find(where: Prisma.PurchaseOrderWhereInput, tx: Tx = this.db) {
    return tx.purchaseOrder.findFirst({ where, include: poInclude });
  }
}
