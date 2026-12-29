import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PageQuery, skipTake } from '../../common/pagination';
import { PrismaService, Tx } from '../../database/prisma.service';

const include = {
  user: { select: { id: true, name: true, email: true, phone: true } },
  role: { include: { permissions: true } },
} satisfies Prisma.MembershipInclude;

@Injectable()
export class MembersRepository {
  constructor(private readonly db: PrismaService) {}

  page(where: Prisma.MembershipWhereInput, q: PageQuery) {
    return Promise.all([
      this.db.membership.findMany({ where, include, orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }], ...skipTake(q) }),
      this.db.membership.count({ where }),
    ]);
  }

  find(organizationId: string, id: string, tx: Tx = this.db) {
    return tx.membership.findFirst({ where: { id, organizationId }, include });
  }

  invitations(where: Prisma.InvitationWhereInput, q: PageQuery) {
    return Promise.all([
      this.db.invitation.findMany({ where, include: { role: { select: { name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      this.db.invitation.count({ where }),
    ]);
  }

  invitationByHash(tokenHash: string, tx: Tx = this.db) {
    return tx.invitation.findUnique({ where: { tokenHash }, include: { organization: true, role: true } });
  }
}
