import { Injectable } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assertCanManageRole } from './authority';
import { CreateRoleDto, UpdateRoleDto } from './roles.dto';
import { RolesRepository } from './roles.repository';

@Injectable()
export class RolesService {
  constructor(private readonly db: PrismaService, private readonly repo: RolesRepository, private readonly audit: AuditService) {}

  async list(t: TenantContext) {
    return (await this.repo.list(t.organizationId)).map(({ permissions, _count, ...r }) => ({
      id: r.id, key: r.key, name: r.name, description: r.description, isSystem: r.isSystem, allWarehouses: r.allWarehouses,
      permissions: permissions.map((p) => p.permission), memberCount: _count.memberships,
    }));
  }

  async create(t: TenantContext, dto: CreateRoleDto, meta: RequestMeta) {
    const shape = { key: null, allWarehouses: dto.allWarehouses ?? false, permissions: dto.permissions.map((permission) => ({ permission })) };
    assertCanManageRole(t, shape);
    return this.db.$transaction(async (tx) => {
      const role = await tx.role.create({
        data: { organizationId: t.organizationId, name: dto.name, description: dto.description, allWarehouses: shape.allWarehouses },
      });
      await tx.rolePermission.createMany({ data: dto.permissions.map((permission) => ({ roleId: role.id, permission })) });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'role.created', entity: 'role', entityId: role.id, metadata: { permissions: dto.permissions } }, meta, tx);
      return { ...role, permissions: dto.permissions };
    });
  }

  private async editable(t: TenantContext, id: string) {
    const role = await this.repo.find(t.organizationId, id);
    if (!role) throw Errors.notFound();
    if (role.isSystem) throw Errors.conflict('SYSTEM_ROLE', 'Built-in roles cannot be changed');
    assertCanManageRole(t, role);
    const own = await this.db.membership.findFirst({ where: { id: t.membershipId, roleId: id } });
    if (own) throw Errors.forbidden('You cannot change your own role');
    if (t.warehouseIds) {
      // A scoped actor may not change a role that people in other warehouses depend on.
      const where = { organizationId: t.organizationId };
      const outside =
        (await this.db.membershipWarehouse.count({ where: { ...where, warehouseId: { notIn: t.warehouseIds }, membership: { roleId: id } } })) +
        (await this.db.invitation.count({ where: { ...where, roleId: id, status: 'PENDING', NOT: { warehouseIds: { isEmpty: true } } , AND: [{ NOT: { warehouseIds: { hasSome: t.warehouseIds } } }] } }));
      if (outside) throw Errors.forbidden('This role is used outside your warehouses');
    }
    return role;
  }

  async update(t: TenantContext, id: string, dto: UpdateRoleDto, meta: RequestMeta) {
    const role = await this.editable(t, id);
    const permissions = dto.permissions ?? role.permissions.map((p) => p.permission);
    assertCanManageRole(t, { key: null, allWarehouses: dto.allWarehouses ?? role.allWarehouses, permissions: permissions.map((permission) => ({ permission })) });
    return this.db.$transaction(async (tx) => {
      const updated = await tx.role.update({ where: { id }, data: { name: dto.name, description: dto.description, allWarehouses: dto.allWarehouses } });
      if (dto.permissions) {
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        await tx.rolePermission.createMany({ data: permissions.map((permission) => ({ roleId: id, permission })) });
      }
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'role.updated', entity: 'role', entityId: id, metadata: { before: role.permissions.map((p) => p.permission), after: permissions } }, meta, tx);
      return { ...updated, permissions };
    });
  }

  async remove(t: TenantContext, id: string, meta: RequestMeta) {
    await this.editable(t, id);
    return this.db.$transaction(async (tx) => {
      const used =
        (await tx.membership.count({ where: { organizationId: t.organizationId, roleId: id } })) +
        (await tx.invitation.count({ where: { organizationId: t.organizationId, roleId: id } }));
      if (used) throw Errors.conflict('ROLE_IN_USE', 'Members or invitations still reference this role');
      await tx.role.delete({ where: { id } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'role.deleted', entity: 'role', entityId: id }, meta, tx);
      return { deleted: true };
    });
  }
}
