import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService, Tx } from '../../database/prisma.service';
import { PERMISSIONS, SYSTEM_ROLES } from './permissions';

@Injectable()
export class RolesRepository implements OnModuleInit {
  constructor(private readonly db: PrismaService) {}

  async onModuleInit() {
    await this.db.permission.createMany({ data: PERMISSIONS.map((code) => ({ code })), skipDuplicates: true });
    // Built-in roles of existing organizations pick up permissions added by a new release.
    for (const t of SYSTEM_ROLES) {
      const roles = await this.db.role.findMany({ where: { key: t.key, isSystem: true }, select: { id: true } });
      if (roles.length) {
        await this.db.rolePermission.createMany({
          data: roles.flatMap((r) => t.permissions.map((permission) => ({ roleId: r.id, permission }))),
          skipDuplicates: true,
        });
      }
    }
  }

  async seedSystemRoles(organizationId: string, tx: Tx) {
    let ownerRoleId = '';
    for (const t of SYSTEM_ROLES) {
      const role = await tx.role.create({
        data: { organizationId, key: t.key, name: t.name, isSystem: true, allWarehouses: t.allWarehouses },
      });
      await tx.rolePermission.createMany({ data: t.permissions.map((permission) => ({ roleId: role.id, permission })) });
      if (t.key === 'owner') ownerRoleId = role.id;
    }
    return ownerRoleId;
  }

  list(organizationId: string) {
    return this.db.role.findMany({
      where: { organizationId },
      include: { permissions: true, _count: { select: { memberships: { where: { status: 'ACTIVE' } } } } },
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
  }

  find(organizationId: string, id: string, tx: Tx = this.db) {
    return tx.role.findFirst({ where: { id, organizationId }, include: { permissions: true } });
  }
}
