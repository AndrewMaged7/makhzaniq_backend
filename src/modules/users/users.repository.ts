import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class UsersRepository {
  constructor(private readonly db: PrismaService) {}

  withMemberships(id: string) {
    return this.db.user.findUniqueOrThrow({
      where: { id },
      include: { memberships: { where: { status: 'ACTIVE' }, include: { organization: { select: { name: true } }, role: { select: { name: true } } } } },
    });
  }

  find(id: string) {
    return this.db.user.findUniqueOrThrow({ where: { id } });
  }

  update(id: string, data: Prisma.UserUpdateInput) {
    return this.db.user.update({ where: { id }, data });
  }
}
