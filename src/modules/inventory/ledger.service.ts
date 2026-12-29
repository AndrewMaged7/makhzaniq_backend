import { Injectable } from '@nestjs/common';
import { TxType } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { D, Dec, sum, ZERO } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { nextNumber } from '../../common/numbering';
import { assertWarehouseAccess } from '../../common/scope';
import { Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { readSettings } from '../organizations/settings';

export interface LedgerLine {
  productId: string;
  warehouseId: string;
  locationId?: string | null;
  /** Signed: positive adds stock, negative removes it. */
  quantity: Dec;
  unitCost?: Dec;
}

export interface Posting {
  type: TxType;
  lines: LedgerLine[];
  reference?: string;
  reason?: string;
  notes?: string;
  supplierId?: string;
  sourceType?: string;
  sourceId?: string;
  reversalOfId?: string;
  occurredAt?: Date;
  /** Warehouse access was already decided by the calling workflow (e.g. both ends of a transfer). */
  scopeChecked?: boolean;
}

/** Movements that change the weighted average cost. */
const COSTED: TxType[] = ['OPENING', 'STOCK_IN', 'PURCHASE_RECEIPT', 'PURCHASE_RETURN', 'REVERSAL'];

/**
 * The only code allowed to change stock. Every change writes immutable ledger lines in the same
 * transaction. Concurrency: the affected product rows are locked in id order, which serialises all
 * movements of a product and cannot deadlock.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly audit: AuditService, private readonly notifications: NotificationsDispatcher) {}

  async lockProducts(tx: Tx, organizationId: string, ids: string[]) {
    const unique = [...new Set(ids)].sort();
    for (const id of unique) await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id}::uuid AND "organizationId" = ${organizationId}::uuid FOR NO KEY UPDATE`;
    const products = await tx.product.findMany({ where: { organizationId, id: { in: unique } } });
    if (products.length !== unique.length) throw Errors.invalid('INVALID_PRODUCT', 'Unknown product');
    return new Map(products.map((p) => [p.id, p]));
  }

  private async lockWarehouses(tx: Tx, organizationId: string, ids: string[]) {
    for (const id of [...new Set(ids)].sort()) {
      // Share lock: conflicts only with warehouse archiving.
      const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "Warehouse" WHERE id = ${id}::uuid AND "organizationId" = ${organizationId}::uuid FOR SHARE`;
      if (!rows.length) throw Errors.notFound();
      if (rows[0].status !== 'ACTIVE') throw Errors.conflict('WAREHOUSE_INACTIVE', 'This warehouse does not accept stock movements');
    }
  }

  private balance(tx: Tx, organizationId: string, warehouseId: string, productId: string) {
    return tx.inventoryBalance.upsert({
      where: { warehouseId_productId: { warehouseId, productId } },
      create: { organizationId, warehouseId, productId },
      update: {},
    });
  }

  /** Reserve (delta > 0) or release (delta < 0) stock for an approved transfer. Caller holds the product locks. */
  async reserve(tx: Tx, organizationId: string, warehouseId: string, productId: string, delta: Dec) {
    const b = await this.balance(tx, organizationId, warehouseId, productId);
    if (delta.gt(0) && b.onHand.minus(b.reserved).lt(delta)) {
      throw Errors.conflict('INSUFFICIENT_STOCK', 'Not enough available stock', { productId, available: b.onHand.minus(b.reserved).toString() });
    }
    await tx.inventoryBalance.update({ where: { id: b.id }, data: { reserved: { increment: delta } } });
  }

  /** Splits a removal across the storage it physically comes from: unlocated stock first, then locations. */
  private async allocate(tx: Tx, line: LedgerLine, onHand: Dec): Promise<LedgerLine[]> {
    const located = await tx.locationBalance.findMany({
      where: { productId: line.productId, quantity: { gt: 0 }, location: { warehouseId: line.warehouseId } },
      orderBy: { location: { code: 'asc' } },
    });
    let need = line.quantity.negated();
    if (line.locationId) {
      const here = located.find((l) => l.locationId === line.locationId)?.quantity ?? ZERO;
      if (here.lt(need)) throw Errors.conflict('INSUFFICIENT_STOCK', 'Not enough stock in this location', { productId: line.productId, available: here.toString() });
      return [line];
    }
    const out: LedgerLine[] = [];
    let unlocated = onHand.minus(sum(located.map((l) => l.quantity)));
    if (unlocated.gt(0)) {
      const take = unlocated.lt(need) ? unlocated : need;
      out.push({ ...line, locationId: null, quantity: take.negated() });
      need = need.minus(take);
    }
    for (const l of located) {
      if (need.lte(0)) break;
      const take = l.quantity.lt(need) ? l.quantity : need;
      out.push({ ...line, locationId: l.locationId, quantity: take.negated() });
      need = need.minus(take);
    }
    if (need.gt(0)) out.push({ ...line, locationId: null, quantity: need.negated() }); // negative stock, when allowed
    return out;
  }

  async post(tx: Tx, t: TenantContext, p: Posting, meta: RequestMeta) {
    const organizationId = t.organizationId;
    if (!p.lines.length || p.lines.some((l) => l.quantity.isZero())) throw Errors.invalid('INVALID_QUANTITY', 'Quantities must not be zero');
    const warehouseIds = p.lines.map((l) => l.warehouseId);
    if (!p.scopeChecked) assertWarehouseAccess(t, ...warehouseIds);
    const products = await this.lockProducts(tx, organizationId, p.lines.map((l) => l.productId));
    await this.lockWarehouses(tx, organizationId, warehouseIds);
    const settings = readSettings((await tx.organization.findUniqueOrThrow({ where: { id: organizationId } })).settings);

    const written: (LedgerLine & { unitCost: Dec; productName: string; sku: string })[] = [];
    const before = new Map<string, { productId: string; warehouseId: string; available: Dec }>();
    for (const line of p.lines) {
      const product = products.get(line.productId)!;
      if (line.quantity.gt(0) && product.status === 'ARCHIVED' && p.type !== 'REVERSAL') {
        throw Errors.conflict('PRODUCT_ARCHIVED', `${product.name} is archived`);
      }
      if (line.locationId) {
        const location = await tx.warehouseLocation.findFirst({ where: { id: line.locationId, organizationId, warehouseId: line.warehouseId } });
        if (!location || (line.quantity.gt(0) && location.status !== 'ACTIVE')) throw Errors.invalid('INVALID_LOCATION', 'Unknown or inactive location for this warehouse');
      }
      const balance = await this.balance(tx, organizationId, line.warehouseId, line.productId);
      const pair = `${product.id}:${line.warehouseId}`;
      if (!before.has(pair)) before.set(pair, { productId: product.id, warehouseId: line.warehouseId, available: balance.onHand.minus(balance.reserved) });
      let parts = [line];
      if (line.quantity.lt(0) && p.type !== 'RELOCATION') {
        const free = balance.onHand.minus(balance.reserved);
        if (!settings.allowNegativeStock && free.plus(line.quantity).lt(0)) {
          throw Errors.conflict('INSUFFICIENT_STOCK', `Not enough available stock for ${product.name}`, { productId: product.id, available: free.toString() });
        }
        parts = await this.allocate(tx, line, balance.onHand);
      }

      if (COSTED.includes(p.type) && line.unitCost !== undefined) await this.revalue(tx, organizationId, product.id, line.quantity, line.unitCost);
      const average = (await tx.product.findUniqueOrThrow({ where: { id: product.id }, select: { averageCost: true } })).averageCost;

      for (const part of parts) {
        if (part.locationId) {
          const key = { locationId_productId: { locationId: part.locationId, productId: part.productId } };
          const current = (await tx.locationBalance.findUnique({ where: key }))?.quantity ?? ZERO;
          const next = current.plus(part.quantity);
          if (next.lt(0)) throw Errors.conflict('INSUFFICIENT_STOCK', 'Not enough stock in this location', { productId: part.productId, available: current.toString() });
          await tx.locationBalance.upsert({ where: key, create: { organizationId, locationId: part.locationId, productId: part.productId, quantity: next }, update: { quantity: next } });
        }
        written.push({ ...part, unitCost: part.unitCost ?? average, productName: product.name, sku: product.sku });
      }
      const updated = await tx.inventoryBalance.update({ where: { id: balance.id }, data: { onHand: { increment: line.quantity } } });
      if (p.type === 'RELOCATION' && line.quantity.gt(0) && !line.locationId) {
        // Moving out of locations back to the unlocated pool: the total is unchanged.
        const located = await tx.locationBalance.aggregate({ where: { productId: line.productId, location: { warehouseId: line.warehouseId } }, _sum: { quantity: true } });
        if (updated.onHand.lt(located._sum.quantity ?? ZERO)) throw Errors.conflict('INSUFFICIENT_STOCK', 'Not enough unlocated stock');
      }
    }

    const transaction = await tx.inventoryTransaction.create({
      data: {
        organizationId, number: await nextNumber(tx, organizationId, 'TRX'), type: p.type, reference: p.reference, reason: p.reason, notes: p.notes,
        supplierId: p.supplierId, sourceType: p.sourceType, sourceId: p.sourceId, reversalOfId: p.reversalOfId, createdById: t.userId, occurredAt: p.occurredAt,
      },
    });
    await tx.inventoryTransactionLine.createMany({
      data: written.map((l) => ({
        organizationId, transactionId: transaction.id, productId: l.productId, warehouseId: l.warehouseId, locationId: l.locationId ?? null,
        quantity: l.quantity, unitCost: l.unitCost, productName: l.productName, sku: l.sku,
      })),
    });
    await this.audit.log({ organizationId, actorUserId: t.userId, action: `inventory.${p.type.toLowerCase()}`, entity: 'inventory_transaction', entityId: transaction.id, metadata: { number: transaction.number } }, meta, tx);

    // Low-stock alert only when this posting crossed the threshold of that warehouse.
    for (const { productId, warehouseId, available: was } of before.values()) {
      const product = products.get(productId)!;
      const b = await tx.inventoryBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId, productId } }, include: { warehouse: { select: { name: true } } } });
      const now = b.onHand.minus(b.reserved);
      const min = b.minStock ?? product.minStock;
      if (min.gt(0) && was.gt(min) && now.lte(min)) {
        await this.notifications.emit({
          organizationId, type: 'LOW_STOCK', title: 'Low stock', body: `${product.name} (${product.sku}) is down to ${now.toString()} ${product.unit} in ${b.warehouse.name}`,
          eventKey: `low:${productId}:${warehouseId}:${transaction.id}`, resourceType: 'product', resourceId: productId,
          permission: 'inventory.stock_in', warehouseIds: [warehouseId],
        }, tx);
      }
    }

    const balances = await tx.inventoryBalance.findMany({ where: { organizationId, productId: { in: [...products.keys()] }, warehouseId: { in: warehouseIds } } });
    return {
      id: transaction.id, number: transaction.number, type: transaction.type, occurredAt: transaction.occurredAt,
      balances: balances.map((b) => ({ productId: b.productId, warehouseId: b.warehouseId, onHand: b.onHand, reserved: b.reserved, available: b.onHand.minus(b.reserved) })),
    };
  }

  /** Weighted average cost, organization-wide per product. Called before the balance is changed. */
  private async revalue(tx: Tx, organizationId: string, productId: string, quantity: Dec, unitCost: Dec) {
    // One after another: inside a transaction all queries share a connection.
    const { _sum } = await tx.inventoryBalance.aggregate({ where: { organizationId, productId }, _sum: { onHand: true } });
    const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { averageCost: true } });
    const transit = await tx.stockTransferLine.findMany({ where: { organizationId, productId, transfer: { status: { in: ['DISPATCHED', 'PARTIALLY_RECEIVED'] } } } });
    const held = (_sum.onHand ?? ZERO).plus(sum(transit.map((l) => l.quantity.minus(l.receivedQuantity).minus(l.returnedQuantity))));
    const total = held.plus(quantity);
    let average: Dec;
    if (held.lte(0)) average = quantity.gt(0) ? unitCost : product.averageCost;
    else if (total.lte(0)) average = product.averageCost;
    else average = held.times(product.averageCost).plus(quantity.times(unitCost)).dividedBy(total);
    await tx.product.update({ where: { id: productId }, data: { averageCost: D(average.lt(0) ? 0 : average.toDecimalPlaces(4)) } });
  }
}
