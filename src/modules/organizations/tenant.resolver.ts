import { Injectable } from '@nestjs/common';
import { TenantContext } from '../../common/context';
import { AppError, Errors } from '../../common/errors';
import { PrismaService } from '../../database/prisma.service';
import { Permission } from '../roles/permissions';

/** Resolves the tenant context from the database on every request. Nothing is taken from the client but the id. */
@Injectable()
export class TenantResolver {
  constructor(private readonly db: PrismaService) {}

  async resolve(userId: string, organizationId: string): Promise<TenantContext> {
    const m = await this.db.membership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      include: { organization: { select: { status: true } }, role: { include: { permissions: true } } },
    });
    // Same answer whether the organization is missing or simply not yours.
    if (!m || m.status !== 'ACTIVE' || m.organization.status === 'DELETED') throw Errors.notFound();
    if (m.organization.status !== 'ACTIVE') throw new AppError(403, 'ORGANIZATION_SUSPENDED', 'This organization is suspended');
    return {
      organizationId,
      userId,
      membershipId: m.id,
      roleKey: m.role.key,
      permissions: new Set(m.role.permissions.map((p) => p.permission as Permission)),
      warehouseIds: m.role.allWarehouses ? null : await this.warehouses(organizationId, m.id),
    };
  }

  private async warehouses(organizationId: string, membershipId: string): Promise<string[]> {
    const rows = await this.db.membershipWarehouse.findMany({ where: { organizationId, membershipId }, select: { warehouseId: true } });
    return rows.map((r) => r.warehouseId);
  }
}
