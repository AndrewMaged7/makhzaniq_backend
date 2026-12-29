import { Injectable } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains, PageQuery, skipTake } from '../../common/pagination';
import { AuditService } from '../audit/audit.service';
import { CategoryDto } from './categories.dto';
import { CategoriesRepository } from './categories.repository';

@Injectable()
export class CategoriesService {
  constructor(private readonly repo: CategoriesRepository, private readonly audit: AuditService) {}

  async list(t: TenantContext, q: PageQuery) {
    const where = { organizationId: t.organizationId, ...(q.search ? { name: contains(q.search) } : {}) };
    const { skip, take } = skipTake(q);
    const [rows, total] = await this.repo.page(where, skip, take);
    return new Paged(rows.map((c) => ({ id: c.id, name: c.name, description: c.description, productCount: c._count.products })), { page: q.page, limit: q.limit, total });
  }

  async create(t: TenantContext, dto: CategoryDto, meta: RequestMeta) {
    const c = await this.repo.create(t.organizationId, dto);
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'category.created', entity: 'category', entityId: c.id }, meta);
    return { id: c.id, name: c.name, description: c.description };
  }

  async update(t: TenantContext, id: string, dto: CategoryDto, meta: RequestMeta) {
    if (!(await this.repo.find(t.organizationId, id))) throw Errors.notFound();
    const c = await this.repo.update(id, dto);
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'category.updated', entity: 'category', entityId: id }, meta);
    return { id: c.id, name: c.name, description: c.description };
  }

  async remove(t: TenantContext, id: string, reassignTo: string | undefined, meta: RequestMeta) {
    const c = await this.repo.find(t.organizationId, id);
    if (!c) throw Errors.notFound();
    if (reassignTo && (reassignTo === id || !(await this.repo.find(t.organizationId, reassignTo)))) {
      throw Errors.invalid('INVALID_CATEGORY', 'Choose another category of this organization');
    }
    if (c._count.products && !reassignTo) throw Errors.conflict('CATEGORY_IN_USE', 'Reassign its products first (reassignTo)', { productCount: c._count.products });
    await this.repo.remove(t.organizationId, id, reassignTo);
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'category.deleted', entity: 'category', entityId: id }, meta);
    return { deleted: true };
  }
}
