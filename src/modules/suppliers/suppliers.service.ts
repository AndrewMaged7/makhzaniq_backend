import { endOfRange } from '../../common/dates';
import { SupplierHistoryQuery } from './suppliers.dto';
import { Injectable } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains, orderBy, PageQuery, skipTake } from '../../common/pagination';
import { warehouseFilter } from '../../common/scope';
import { AuditService } from '../audit/audit.service';
import { CreateSupplierDto, SupplierQuery, UpdateSupplierDto } from './suppliers.dto';
import { SuppliersRepository } from './suppliers.repository';

@Injectable()
export class SuppliersService {
  constructor(private readonly repo: SuppliersRepository, private readonly audit: AuditService) {}

  private view(s: any) {
    const { organizationId, _count, ...rest } = s;
    return { ...rest, ...(_count ? { productCount: _count.productSuppliers, orderCount: _count.purchaseOrders } : {}) };
  }

  async list(t: TenantContext, q: SupplierQuery) {
    const { skip, take } = skipTake(q);
    const [rows, total] = await this.repo.page(
      {
        organizationId: t.organizationId,
        status: q.status ?? { not: 'ARCHIVED' },
        ...(q.search ? { OR: [{ name: contains(q.search) }, { companyName: contains(q.search) }, { phone: contains(q.search) }] } : {}),
      },
      orderBy(q, ['name', 'createdAt'], 'name', 'asc'), skip, take,
    );
    return new Paged(rows.map((r) => this.view(r)), { page: q.page, limit: q.limit, total });
  }

  private async get(t: TenantContext, id: string) {
    const s = await this.repo.find(t.organizationId, id);
    if (!s) throw Errors.notFound();
    return s;
  }

  async details(t: TenantContext, id: string, q: SupplierHistoryQuery) {
    const supplier = this.view(await this.get(t, id));
    const products = (await this.repo.products(t.organizationId, id)).map((p) => p.product);
    // Purchase history is financial data and also follows the warehouse scope.
    if (!t.permissions.has('purchase_order.read')) return { ...supplier, products };
    const { skip, take } = skipTake(q);
    const [orders, total, received] = await this.repo.orders({ organizationId: t.organizationId, supplierId: id, warehouseId: warehouseFilter(t), orderDate: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOfRange(q.to) : undefined } }, skip, take);
    return { ...supplier, products, purchaseHistory: { orders, total, page: q.page, limit: q.limit, receivedOrdersTotal: received._sum.total ?? '0' } };
  }

  async create(t: TenantContext, dto: CreateSupplierDto, meta: RequestMeta) {
    const s = await this.repo.create({ ...dto, organizationId: t.organizationId });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'supplier.created', entity: 'supplier', entityId: s.id }, meta);
    return this.view(s);
  }

  async update(t: TenantContext, id: string, dto: UpdateSupplierDto, meta: RequestMeta) {
    await this.get(t, id);
    const s = await this.repo.update(id, { ...dto });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'supplier.updated', entity: 'supplier', entityId: id, metadata: { fields: Object.keys(dto) } }, meta);
    return this.view(s);
  }
}
