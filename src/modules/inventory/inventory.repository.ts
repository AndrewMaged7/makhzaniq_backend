import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class InventoryRepository {
  constructor(private readonly db: PrismaService) {}

  /** Stock status compares two tables' columns, so this one is hand-written (fully parameterised). */
  async overview(organizationId: string, f: { warehouseIds: string[] | null; categoryId?: string; search?: string; status?: string; skip: number; take: number }) {
    const conditions = [Prisma.sql`b."organizationId" = ${organizationId}::uuid`, Prisma.sql`p.status <> 'ARCHIVED'`];
    if (f.warehouseIds) conditions.push(Prisma.sql`b."warehouseId" = ANY(${f.warehouseIds}::uuid[])`);
    if (f.categoryId) conditions.push(Prisma.sql`p."categoryId" = ${f.categoryId}::uuid`);
    if (f.search) {
      const like = `%${f.search.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(Prisma.sql`(p.name ILIKE ${like} OR p.sku ILIKE ${like} OR p.barcode ILIKE ${like})`);
    }
    if (f.status === 'OUT_OF_STOCK') conditions.push(Prisma.sql`b."onHand" - b.reserved <= 0`);
    if (f.status === 'LOW_STOCK') conditions.push(Prisma.sql`b."onHand" - b.reserved > 0 AND b."onHand" - b.reserved <= COALESCE(b."minStock", p."minStock")`);
    if (f.status === 'IN_STOCK') conditions.push(Prisma.sql`b."onHand" - b.reserved > COALESCE(b."minStock", p."minStock")`);
    const from = Prisma.sql`FROM "InventoryBalance" b JOIN "Product" p ON p.id = b."productId" JOIN "Warehouse" w ON w.id = b."warehouseId" WHERE ${Prisma.join(conditions, ' AND ')}`;
    const rows = await this.db.$queryRaw<any[]>`
      SELECT b."productId", p.name AS "productName", p.sku, b."warehouseId", w.name AS "warehouseName",
             b."onHand", b.reserved, b."onHand" - b.reserved AS available, COALESCE(b."minStock", p."minStock") AS "minStock",
             CASE WHEN b."onHand" - b.reserved <= 0 THEN 'OUT_OF_STOCK' WHEN b."onHand" - b.reserved <= COALESCE(b."minStock", p."minStock") THEN 'LOW_STOCK' ELSE 'IN_STOCK' END AS "stockStatus"
      ${from} ORDER BY p.name, w.name, b.id LIMIT ${f.take} OFFSET ${f.skip}`;
    const [{ total }] = await this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total ${from}`;
    return { rows, total };
  }

  locations(organizationId: string, keys: { productId: string; warehouseId: string }[]) {
    if (!keys.length) return Promise.resolve([]);
    return this.db.locationBalance.findMany({
      where: { organizationId, quantity: { gt: 0 }, OR: keys.map((k) => ({ productId: k.productId, location: { warehouseId: k.warehouseId } })) },
      include: { location: { select: { warehouseId: true, code: true, name: true } } },
    });
  }

  transactions(where: Prisma.InventoryTransactionWhereInput, lineWhere: Prisma.InventoryTransactionLineWhereInput, skip: number, take: number) {
    return Promise.all([
      this.db.inventoryTransaction.findMany({
        where, skip, take, orderBy: [{ occurredAt: 'desc' }, { number: 'desc' }],
        include: { inventoryTransactionLines: { where: lineWhere, include: { warehouse: { select: { name: true } }, location: { select: { code: true } } } } },
      }),
      this.db.inventoryTransaction.count({ where }),
    ]);
  }

  userNames(ids: string[]) {
    return this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  }
}
