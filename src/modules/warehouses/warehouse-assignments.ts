import { Injectable } from '@nestjs/common';
import { Errors } from '../../common/errors';
import { PrismaService, Tx } from '../../database/prisma.service';
import { WarehouseAssignments } from '../members/members.service';

@Injectable()
export class PrismaWarehouseAssignments extends WarehouseAssignments {
  constructor(private readonly db: PrismaService) {
    super();
  }

  async get(organizationId: string, membershipIds: string[]) {
    const rows = await this.db.membershipWarehouse.findMany({ where: { organizationId, membershipId: { in: membershipIds } } });
    const map = new Map<string, string[]>();
    for (const r of rows) map.set(r.membershipId, [...(map.get(r.membershipId) ?? []), r.warehouseId]);
    return map;
  }

  async set(organizationId: string, membershipId: string, warehouseIds: string[], tx: Tx) {
    await tx.membershipWarehouse.deleteMany({ where: { organizationId, membershipId } });
    await tx.membershipWarehouse.createMany({ data: warehouseIds.map((warehouseId) => ({ organizationId, membershipId, warehouseId })) });
  }

  async validate(organizationId: string, warehouseIds: string[], tx: Tx = this.db) {
    if (!warehouseIds.length) return;
    const found = await tx.warehouse.count({ where: { organizationId, id: { in: warehouseIds }, status: { not: 'ARCHIVED' } } });
    if (found !== warehouseIds.length) throw Errors.invalid('INVALID_WAREHOUSE', 'One or more warehouses are unknown or archived');
  }
}
