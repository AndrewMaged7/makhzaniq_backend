import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { endOfRange } from '../../common/dates';
import { ReportFilters, ReportType } from './reports.dto';

const AND = (c: Prisma.Sql[]) => Prisma.join(c, ' AND ');

/** Every query starts from the tenant id and the caller's warehouse scope. All values are bound parameters. */
@Injectable()
export class ReportsRepository {
  constructor(private readonly db: PrismaService) {}

  build(type: ReportType, organizationId: string, warehouses: string[] | null, f: ReportFilters): { sql: Prisma.Sql; sums: string[] } {
    const org = (a: string) => Prisma.sql`${Prisma.raw(a)}."organizationId" = ${organizationId}::uuid`;
    const scope = (column: string) => (warehouses ? [Prisma.sql`${Prisma.raw(column)} = ANY(${warehouses}::uuid[])`] : []);
    const eq = (column: string, v?: string) => (v ? [Prisma.sql`${Prisma.raw(column)} = ${v}::uuid`] : []);
    const dates = (column: string) => [
      ...(f.from ? [Prisma.sql`${Prisma.raw(column)} >= ${new Date(f.from)}`] : []),
      ...(f.to ? [Prisma.sql`${Prisma.raw(column)} <= ${endOfRange(f.to)}`] : []),
    ];
    const bySupplier = (product: string) =>
      f.supplierId ? [Prisma.sql`EXISTS (SELECT 1 FROM "ProductSupplier" ps WHERE ps."productId" = ${Prisma.raw(product)} AND ps."supplierId" = ${f.supplierId}::uuid)`] : [];

    switch (type) {
      case 'inventory':
        return {
          sums: ['onHand', 'value'],
          sql: Prisma.sql`
            SELECT p.name AS product, p.sku, w.name AS warehouse, b."onHand", b.reserved, b."onHand" - b.reserved AS available,
                   p."averageCost", ROUND(b."onHand" * p."averageCost", 2) AS value
            FROM "InventoryBalance" b JOIN "Product" p ON p.id = b."productId" JOIN "Warehouse" w ON w.id = b."warehouseId"
            WHERE ${AND([org('b'), ...scope('b."warehouseId"'), ...eq('b."warehouseId"', f.warehouseId), ...eq('b."productId"', f.productId), ...bySupplier('p.id')])}
            ORDER BY p.name, w.name`,
        };
      case 'movements':
        return {
          sums: ['quantityIn', 'quantityOut'],
          sql: Prisma.sql`
            SELECT l."productName" AS product, l.sku, w.name AS warehouse,
                   COALESCE(SUM(l.quantity) FILTER (WHERE l.quantity > 0), 0) AS "quantityIn",
                   COALESCE(-SUM(l.quantity) FILTER (WHERE l.quantity < 0), 0) AS "quantityOut",
                   SUM(l.quantity) AS net
            FROM "InventoryTransactionLine" l JOIN "InventoryTransaction" t ON t.id = l."transactionId" JOIN "Warehouse" w ON w.id = l."warehouseId"
            WHERE ${AND([org('l'), Prisma.sql`t.type <> 'RELOCATION'`, ...scope('l."warehouseId"'), ...eq('l."warehouseId"', f.warehouseId), ...eq('l."productId"', f.productId), ...dates('t."occurredAt"'), ...bySupplier('l."productId"')])}
            GROUP BY l."productName", l.sku, w.name ORDER BY 1, 3`,
        };
      case 'warehouses':
        return {
          sums: ['totalQuantity', 'value'],
          sql: Prisma.sql`
            SELECT w.name AS warehouse, w.code, w.status::text AS status, COUNT(b.id) FILTER (WHERE b."onHand" <> 0)::int AS products,
                   COALESCE(SUM(b."onHand"), 0) AS "totalQuantity", COALESCE(ROUND(SUM(b."onHand" * p."averageCost"), 2), 0) AS value
            FROM "Warehouse" w LEFT JOIN "InventoryBalance" b ON b."warehouseId" = w.id LEFT JOIN "Product" p ON p.id = b."productId"
            WHERE ${AND([org('w'), ...scope('w.id'), ...eq('w.id', f.warehouseId)])}
            GROUP BY w.id ORDER BY w.name`,
        };
      case 'purchases':
        return {
          sums: ['total'],
          sql: Prisma.sql`
            SELECT o.number, s.name AS supplier, w.name AS warehouse, o.status::text AS status, o."orderDate", o.subtotal, o."discountTotal", o."taxTotal", o.total, o.currency
            FROM "PurchaseOrder" o JOIN "Supplier" s ON s.id = o."supplierId" JOIN "Warehouse" w ON w.id = o."warehouseId"
            WHERE ${AND([org('o'), ...scope('o."warehouseId"'), ...eq('o."warehouseId"', f.warehouseId), ...eq('o."supplierId"', f.supplierId), ...dates('o."orderDate"'),
              ...(f.productId ? [Prisma.sql`EXISTS (SELECT 1 FROM "PurchaseOrderLine" pl WHERE pl."purchaseOrderId" = o.id AND pl."productId" = ${f.productId}::uuid)`] : [])])}
            ORDER BY o."orderDate" DESC, o.number`,
        };
      case 'suppliers':
        return {
          sums: ['orderedValue'],
          sql: Prisma.sql`
            SELECT s.name AS supplier, COUNT(o.id)::int AS orders,
                   COALESCE(SUM(o.total) FILTER (WHERE o.status IN ('APPROVED','PARTIALLY_RECEIVED','RECEIVED','CLOSED')), 0) AS "orderedValue",
                   MAX(o."orderDate") AS "lastOrder"
            FROM "Supplier" s LEFT JOIN "PurchaseOrder" o ON ${AND([Prisma.sql`o."supplierId" = s.id`, ...scope('o."warehouseId"'), ...eq('o."warehouseId"', f.warehouseId), ...dates('o."orderDate"')])}
            WHERE ${AND([org('s'), ...eq('s.id', f.supplierId)])}
            GROUP BY s.id ORDER BY 3 DESC, 1`,
        };
      case 'low-stock':
        return {
          sums: [],
          sql: Prisma.sql`
            SELECT p.name AS product, p.sku, w.name AS warehouse, COALESCE(b."minStock", p."minStock") AS "minStock",
                   b."onHand" - b.reserved AS available,
                   GREATEST(COALESCE(b."minStock", p."minStock") - (b."onHand" - b.reserved), 0) AS shortage
            FROM "InventoryBalance" b JOIN "Product" p ON p.id = b."productId" JOIN "Warehouse" w ON w.id = b."warehouseId"
            WHERE ${AND([org('b'), Prisma.sql`p.status = 'ACTIVE'`, Prisma.sql`w.status = 'ACTIVE'`, Prisma.sql`COALESCE(b."minStock", p."minStock") > 0`,
              Prisma.sql`b."onHand" - b.reserved <= COALESCE(b."minStock", p."minStock")`,
              ...scope('b."warehouseId"'), ...eq('b."warehouseId"', f.warehouseId), ...eq('p.id', f.productId), ...bySupplier('p.id')])}
            ORDER BY 6 DESC, 1, 3`,
        };
      case 'transactions':
        return {
          sums: [],
          sql: Prisma.sql`
            SELECT t.number, t.type::text AS type, t."occurredAt", l."productName" AS product, l.sku, w.name AS warehouse, l.quantity, u.name AS actor, t.reference
            FROM "InventoryTransactionLine" l JOIN "InventoryTransaction" t ON t.id = l."transactionId" JOIN "Warehouse" w ON w.id = l."warehouseId" JOIN "User" u ON u.id = t."createdById"
            WHERE ${AND([org('l'), ...scope('l."warehouseId"'), ...eq('l."warehouseId"', f.warehouseId), ...eq('l."productId"', f.productId), ...eq('t."supplierId"', f.supplierId), ...dates('t."occurredAt"')])}
            ORDER BY t."occurredAt" DESC, t.number`,
        };
    }
  }

  async run(q: { sql: Prisma.Sql; sums: string[] }, skip: number, take: number) {
    const rows = await this.db.$queryRaw<any[]>`SELECT x.*, COUNT(*) OVER()::int AS "__total" FROM (${q.sql}) x LIMIT ${take} OFFSET ${skip}`;
    let totals: Record<string, unknown> = {};
    if (q.sums.length) {
      const cols = Prisma.join(q.sums.map((s) => Prisma.raw(`COALESCE(SUM(x."${s}"), 0) AS "${s}"`)));
      [totals] = await this.db.$queryRaw<any[]>`SELECT ${cols} FROM (${q.sql}) x`;
    }
    const total = rows[0]?.__total ?? 0;
    return { rows: rows.map(({ __total, ...r }) => r), total, totals };
  }
}
