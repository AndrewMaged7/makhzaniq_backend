import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../database/prisma.service';

@Injectable()
export class OrganizationsRepository {
  constructor(private readonly db: PrismaService) {}

  membershipsOf(userId: string) {
    return this.db.membership.findMany({
      where: { userId, status: 'ACTIVE', organization: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
      include: { organization: true, role: { select: { name: true, key: true, allWarehouses: true } } },
      orderBy: { joinedAt: 'asc' },
    });
  }

  find(id: string, tx: Tx = this.db) {
    return tx.organization.findUniqueOrThrow({ where: { id } });
  }

  update(id: string, data: Prisma.OrganizationUpdateInput, tx: Tx = this.db) {
    return tx.organization.update({ where: { id }, data });
  }

  activeOwnerCount(organizationId: string, tx: Tx) {
    return tx.membership.count({ where: { organizationId, status: 'ACTIVE', role: { key: 'owner' } } });
  }
}
