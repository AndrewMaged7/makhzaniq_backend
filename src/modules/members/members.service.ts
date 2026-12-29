import { Injectable } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains } from '../../common/pagination';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BillingLimits } from '../billing/limits.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { assertCanManageRole, assertWarehouseSubset } from '../roles/authority';
import { RolesRepository } from '../roles/roles.repository';
import { MemberQuery, UpdateMemberDto } from './members.dto';
import { MembersRepository } from './members.repository';

/** Warehouse assignment storage is plugged in by the warehouse module (phase 3). */
export abstract class WarehouseAssignments {
  abstract get(organizationId: string, membershipIds: string[]): Promise<Map<string, string[]>>;
  abstract set(organizationId: string, membershipId: string, warehouseIds: string[], tx: Tx): Promise<void>;
  abstract validate(organizationId: string, warehouseIds: string[], tx?: Tx): Promise<void>;
}

@Injectable()
export class MembersService {
  constructor(
    private readonly db: PrismaService,
    private readonly repo: MembersRepository,
    private readonly orgs: OrganizationsRepository,
    private readonly roles: RolesRepository,
    private readonly audit: AuditService,
    private readonly warehouses: WarehouseAssignments,
    private readonly limits: BillingLimits,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  private view(m: NonNullable<Awaited<ReturnType<MembersRepository['find']>>>, warehouseIds: string[]) {
    return {
      membershipId: m.id, userId: m.userId, name: m.user.name, email: m.user.email, phone: m.user.phone,
      roleId: m.roleId, role: m.role.name, status: m.status, joinedAt: m.joinedAt, warehouseIds,
    };
  }

  async list(t: TenantContext, q: MemberQuery) {
    const [rows, total] = await this.repo.page(
      {
        organizationId: t.organizationId,
        roleId: q.roleId,
        ...(q.warehouseId ? { membershipWarehouses: { some: { warehouseId: q.warehouseId } } } : {}),
        status: q.status ?? { not: 'REMOVED' },
        ...(q.search ? { user: { OR: [{ name: contains(q.search) }, { email: contains(q.search) }] } } : {}),
      },
      q,
    );
    const assigned = await this.warehouses.get(t.organizationId, rows.map((r) => r.id));
    return new Paged(rows.map((m) => this.view(m, assigned.get(m.id) ?? [])), { page: q.page, limit: q.limit, total });
  }

  async get(t: TenantContext, id: string) {
    const m = await this.repo.find(t.organizationId, id);
    if (!m) throw Errors.notFound();
    const assigned = await this.warehouses.get(t.organizationId, [id]);
    const activity = t.permissions.has('audit.read')
      ? await this.db.auditLog.findMany({ where: { organizationId: t.organizationId, actorUserId: m.userId }, orderBy: { createdAt: 'desc' }, take: 20 })
      : [];
    return { ...this.view(m, assigned.get(id) ?? []), activity };
  }

  async update(t: TenantContext, id: string, dto: UpdateMemberDto, meta: RequestMeta) {
    if (id === t.membershipId) throw Errors.forbidden('You cannot change your own membership');
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const target = await this.repo.find(t.organizationId, id, tx);
      if (!target) throw Errors.notFound();
      assertCanManageRole(t, target.role);
      if (t.warehouseIds) assertWarehouseSubset(t, (await this.warehouses.get(t.organizationId, [id])).get(id) ?? []);
      let newRole = target.role;
      if (dto.roleId && dto.roleId !== target.roleId) {
        const found = await this.roles.find(t.organizationId, dto.roleId, tx);
        if (!found) throw Errors.invalid('INVALID_ROLE', 'Unknown role');
        assertCanManageRole(t, found);
        newRole = found;
      }
      const losesOwner = target.role.key === 'owner' && target.status === 'ACTIVE' && (newRole.key !== 'owner' || (dto.status && dto.status !== 'ACTIVE'));
      if (losesOwner && (await this.orgs.activeOwnerCount(t.organizationId, tx)) <= 1) {
        throw Errors.conflict('LAST_OWNER', 'The organization must keep at least one active owner');
      }
      if (dto.warehouseIds) {
        assertWarehouseSubset(t, dto.warehouseIds);
        await this.warehouses.validate(t.organizationId, dto.warehouseIds, tx);
        await this.warehouses.set(t.organizationId, id, dto.warehouseIds, tx);
      }
      if (target.status === 'REMOVED' && dto.status && dto.status !== 'REMOVED') await this.limits.assertCanAdd(t.organizationId, 'members', tx);
      await tx.membership.update({ where: { id }, data: { roleId: newRole.id, status: dto.status } });
      if (newRole.id !== target.roleId) {
        await this.notifications.emit(
          { organizationId: t.organizationId, type: 'SECURITY', title: 'Your role changed', body: `Your role is now ${newRole.name}`, eventKey: `role:${id}:${Date.now()}`, userIds: [target.userId] },
          tx,
        );
      }
      await this.audit.log(
        {
          organizationId: t.organizationId, actorUserId: t.userId, action: 'member.updated', entity: 'membership', entityId: id,
          metadata: { before: { roleId: target.roleId, status: target.status }, after: { roleId: newRole.id, status: dto.status ?? target.status, warehouseIds: dto.warehouseIds ?? null } },
        },
        meta,
        tx,
      );
      return { membershipId: id, roleId: newRole.id, role: newRole.name, status: dto.status ?? target.status };
    });
  }
}
