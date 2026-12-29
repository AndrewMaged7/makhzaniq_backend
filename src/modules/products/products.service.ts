import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { D, sum } from '../../common/decimal';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains, orderBy, skipTake } from '../../common/pagination';
import { assertWarehouseAccess, warehouseFilter } from '../../common/scope';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BillingLimits } from '../billing/limits.service';
import { FilesService } from '../files/files.service';
import { LedgerService } from '../inventory/ledger.service';
import { BarcodeQuery, CreateProductDto, ProductQuery, UpdateProductDto } from './products.dto';
import { ProductsRepository } from './products.repository';

type Row = NonNullable<Awaited<ReturnType<ProductsRepository['find']>>>;

@Injectable()
export class ProductsService {
  constructor(
    private readonly db: PrismaService,
    private readonly repo: ProductsRepository,
    private readonly audit: AuditService,
    private readonly limits: BillingLimits,
    private readonly ledger: LedgerService,
    private readonly files: FilesService,
  ) {}

  private view(t: TenantContext, p: Row) {
    const onHand = sum(p.inventoryBalances.map((b) => b.onHand));
    const reserved = sum(p.inventoryBalances.map((b) => b.reserved));
    const available = onHand.minus(reserved);
    return {
      id: p.id, name: p.name, sku: p.sku, barcode: p.barcode, description: p.description, category: p.category, unit: p.unit,
      sellingPrice: p.sellingPrice,
      // Cost figures are limited to people who buy or report.
      ...(t.permissions.has('report.view') || t.permissions.has('product.update') ? { purchasePrice: p.purchasePrice, averageCost: p.averageCost } : {}),
      minStock: p.minStock, status: p.status, version: p.version,
      imageUrl: p.imageFileId ? this.files.signedUrl(p.imageFileId) : null,
      suppliers: p.productSuppliers.map((s) => s.supplier),
      onHand, reserved, available,
      // Thresholds are per warehouse, so one short warehouse marks the product even if the total looks healthy.
      stockStatus: available.lte(0) ? 'OUT_OF_STOCK' : this.breakdown(p).some((w) => w.stockStatus !== 'IN_STOCK' && w.minStock.gt(0)) ? 'LOW_STOCK' : 'IN_STOCK',
    };
  }

  private breakdown(p: Row) {
    return p.inventoryBalances.map((b) => {
      const available = b.onHand.minus(b.reserved);
      const minStock = b.minStock ?? p.minStock;
      return {
        warehouseId: b.warehouseId, warehouseName: b.warehouse.name, onHand: b.onHand, reserved: b.reserved, available,
        minStock, customMinStock: b.minStock !== null,
        stockStatus: available.lte(0) ? 'OUT_OF_STOCK' : available.lte(minStock) ? 'LOW_STOCK' : 'IN_STOCK',
      };
    });
  }

  async list(t: TenantContext, q: ProductQuery) {
    const warehouse = warehouseFilter(t, q.warehouseId);
    const where: Prisma.ProductWhereInput = {
      organizationId: t.organizationId,
      categoryId: q.categoryId,
      status: q.status ?? { not: 'ARCHIVED' },
      ...(q.supplierId ? { productSuppliers: { some: { supplierId: q.supplierId } } } : {}),
      ...(q.warehouseId ? { inventoryBalances: { some: { warehouseId: q.warehouseId } } } : {}),
      ...(q.search ? { OR: [{ name: contains(q.search) }, { sku: contains(q.search) }, { barcode: contains(q.search) }] } : {}),
    };
    const { skip, take } = skipTake(q);
    const [rows, total] = await this.repo.page(where, orderBy(q, ['name', 'sku', 'createdAt', 'sellingPrice'], 'name', 'asc'), skip, take, warehouse);
    return new Paged(rows.map((p) => this.view(t, p)), { page: q.page, limit: q.limit, total });
  }

  private async get(t: TenantContext, id: string, warehouse: any, tx?: Tx) {
    const p = await this.repo.find({ id, organizationId: t.organizationId }, warehouse, tx);
    if (!p) throw Errors.notFound();
    return p;
  }

  async details(t: TenantContext, id: string, warehouseId?: string) {
    const scope = warehouseFilter(t, warehouseId);
    const p = await this.get(t, id, scope);
    const movements = await this.repo.movements(t.organizationId, id, scope);
    return {
      ...this.view(t, p),
      warehouses: this.breakdown(p),
      recentMovements: movements.map((m) => ({ transactionId: m.transactionId, number: m.transaction.number, type: m.transaction.type, occurredAt: m.transaction.occurredAt, warehouseName: m.warehouse.name, quantity: m.quantity })),
    };
  }

  private async checkReferences(t: TenantContext, categoryId: string | null | undefined, supplierIds: string[] | undefined, tx: Tx) {
    if (categoryId && !(await tx.category.findFirst({ where: { id: categoryId, organizationId: t.organizationId } }))) {
      throw Errors.invalid('INVALID_CATEGORY', 'Unknown category');
    }
    if (supplierIds?.length && (await tx.supplier.count({ where: { id: { in: supplierIds }, organizationId: t.organizationId } })) !== supplierIds.length) {
      throw Errors.invalid('INVALID_SUPPLIER', 'Unknown supplier');
    }
  }

  async create(t: TenantContext, dto: CreateProductDto, meta: RequestMeta) {
    const { supplierIds, openingStock, purchasePrice, sellingPrice, minStock, ...rest } = dto;
    if (openingStock && !t.permissions.has('inventory.stock_in')) throw Errors.forbidden('Opening stock requires inventory.stock_in');
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      await this.limits.assertCanAdd(t.organizationId, 'products', tx);
      await this.checkReferences(t, dto.categoryId, supplierIds, tx);
      const p = await tx.product.create({
        data: { ...rest, organizationId: t.organizationId, purchasePrice: D(purchasePrice ?? 0), sellingPrice: D(sellingPrice ?? 0), minStock: D(minStock ?? 0) },
      });
      await tx.productSupplier.createMany({ data: (supplierIds ?? []).map((supplierId) => ({ organizationId: t.organizationId, productId: p.id, supplierId })) });
      let openingTransactionNumber: string | undefined;
      if (openingStock) {
        const posted = await this.ledger.post(tx, t, {
          type: 'OPENING',
          lines: [{ productId: p.id, warehouseId: openingStock.warehouseId, locationId: openingStock.locationId, quantity: D(openingStock.quantity), unitCost: p.purchasePrice }],
        }, meta);
        openingTransactionNumber = posted.number;
      }
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'product.created', entity: 'product', entityId: p.id }, meta, tx);
      const full = await this.get(t, p.id, warehouseFilter(t), tx);
      return { ...this.view(t, full), openingTransactionNumber };
    });
  }

  async update(t: TenantContext, id: string, dto: UpdateProductDto, meta: RequestMeta) {
    const { version, supplierIds, purchasePrice, sellingPrice, minStock, ...rest } = dto;
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const before = await this.get(t, id, undefined, tx);
      if (before.status === 'ARCHIVED' && dto.status && dto.status !== 'ARCHIVED') await this.limits.assertCanAdd(t.organizationId, 'products', tx);
      await this.checkReferences(t, dto.categoryId, supplierIds, tx);
      if (dto.status === 'ARCHIVED' && before.status !== 'ARCHIVED') {
        if (!t.permissions.has('product.delete')) throw Errors.forbidden();
        await this.assertArchivable(tx, t, id);
      }
      const num = (v: number | undefined) => (v === undefined ? undefined : D(v));
      const updated = await tx.product.updateMany({
        where: { id, organizationId: t.organizationId, version },
        data: { ...rest, purchasePrice: num(purchasePrice), sellingPrice: num(sellingPrice), minStock: num(minStock), version: { increment: 1 } },
      });
      if (!updated.count) throw Errors.conflict('STALE_UPDATE', 'The product was changed by someone else, reload it');
      if (supplierIds) {
        await tx.productSupplier.deleteMany({ where: { organizationId: t.organizationId, productId: id } });
        await tx.productSupplier.createMany({ data: supplierIds.map((supplierId) => ({ organizationId: t.organizationId, productId: id, supplierId })) });
      }
      await this.audit.log({
        organizationId: t.organizationId, actorUserId: t.userId, action: 'product.updated', entity: 'product', entityId: id,
        metadata: { before: { name: before.name, sku: before.sku, sellingPrice: before.sellingPrice.toString(), status: before.status }, fields: Object.keys(dto) },
      }, meta, tx);
      return this.view(t, await this.get(t, id, warehouseFilter(t), tx));
    });
  }

  async setWarehouseMinStock(t: TenantContext, productId: string, warehouseId: string, value: number | null, meta: RequestMeta) {
    assertWarehouseAccess(t, warehouseId);
    return this.db.$transaction(async (tx) => {
      const organizationId = t.organizationId;
      await this.ledger.lockProducts(tx, organizationId, [productId]).catch(() => { throw Errors.notFound(); });
      const product = await tx.product.findFirstOrThrow({ where: { id: productId, organizationId } });
      if (product.status === 'ARCHIVED') throw Errors.conflict('PRODUCT_ARCHIVED', `${product.name} is archived`);
      if (!(await tx.warehouse.findFirst({ where: { id: warehouseId, organizationId, status: { not: 'ARCHIVED' } } }))) throw Errors.notFound();
      const minStock = value === null ? null : D(value);
      await tx.inventoryBalance.upsert({
        where: { warehouseId_productId: { warehouseId, productId } },
        create: { organizationId, warehouseId, productId, minStock },
        update: { minStock },
      });
      await this.audit.log({ organizationId, actorUserId: t.userId, action: 'product.min_stock_changed', entity: 'product', entityId: productId, metadata: { warehouseId, minStock: value } }, meta, tx);
      return { productId, warehouseId, minStock: minStock ?? product.minStock, customMinStock: value !== null };
    });
  }

  /** Archiving hides a product, so nothing may still be on hand, reserved, in transit or expected. */
  private async assertArchivable(tx: Tx, t: TenantContext, id: string) {
    await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id}::uuid AND "organizationId" = ${t.organizationId}::uuid FOR UPDATE`;
    const organizationId = t.organizationId;
    if (await tx.inventoryBalance.count({ where: { organizationId, productId: id, OR: [{ onHand: { not: 0 } }, { reserved: { not: 0 } }] } })) {
      throw Errors.conflict('PRODUCT_HAS_STOCK', 'Remove the remaining stock before archiving this product');
    }
    const open =
      (await tx.stockTransferLine.count({ where: { organizationId, productId: id, transfer: { status: { in: ['PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED'] } } } })) +
      (await tx.purchaseOrderLine.count({ where: { organizationId, productId: id, purchaseOrder: { status: { in: ['SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED'] } } } })) +
      (await tx.stockAdjustment.count({ where: { organizationId, productId: id, status: 'PENDING' } })) +
      (await tx.stockCountLine.count({ where: { organizationId, productId: id, count: { status: { in: ['IN_PROGRESS', 'SUBMITTED'] } } } }));
    if (open) throw Errors.conflict('PRODUCT_IN_USE', 'Finish or cancel the open transfers, orders, adjustments and counts first');
  }

  /** Products with history are archived, never destroyed. */
  async remove(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const p = await this.get(t, id, undefined, tx);
      await this.assertArchivable(tx, t, id);
      const archive = await this.repo.hasHistory(t.organizationId, id, tx);
      if (archive) await tx.product.update({ where: { id }, data: { status: 'ARCHIVED' } });
      else {
        await tx.inventoryBalance.deleteMany({ where: { productId: id } });
        await tx.product.delete({ where: { id } });
      }
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: archive ? 'product.archived' : 'product.deleted', entity: 'product', entityId: id, metadata: { sku: p.sku } }, meta, tx);
      return archive ? { id, status: 'ARCHIVED' } : { id, deleted: true };
    });
  }

  /** Read only: scanning never changes stock. */
  async barcode(t: TenantContext, q: BarcodeQuery) {
    const scope = warehouseFilter(t, q.warehouseId);
    const p = await this.repo.find({ organizationId: t.organizationId, status: { not: 'ARCHIVED' }, OR: [{ barcode: q.code }, { sku: q.code }] }, scope);
    if (!p) throw Errors.notFound();
    const can = (x: Parameters<typeof t.permissions.has>[0]) => t.permissions.has(x);
    return {
      ...this.view(t, p),
      warehouses: this.breakdown(p),
      allowedActions: {
        stockIn: can('inventory.stock_in') && p.status === 'ACTIVE',
        stockOut: can('inventory.stock_out'),
        transfer: can('inventory.transfer.create'),
        adjust: can('inventory.adjust'),
      },
    };
  }
}
