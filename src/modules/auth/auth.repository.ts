import { Injectable } from '@nestjs/common';
import { OtpPurpose, Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../database/prisma.service';

@Injectable()
export class AuthRepository {
  constructor(private readonly db: PrismaService) {}

  findUserByEmail(email: string) {
    return this.db.user.findUnique({ where: { email } });
  }

  findUser(id: string) {
    return this.db.user.findUniqueOrThrow({ where: { id } });
  }

  createChallenge(data: Prisma.OtpChallengeCreateInput, tx: Tx = this.db) {
    return tx.otpChallenge.create({ data });
  }

  /** Atomically spends one attempt; returns null when the challenge is unusable. */
  async spendAttempt(id: string, purpose: OtpPurpose, maxAttempts: number) {
    const spent = await this.db.otpChallenge.updateMany({
      where: { id, purpose, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: maxAttempts } },
      data: { attempts: { increment: 1 } },
    });
    return spent.count ? this.db.otpChallenge.findUnique({ where: { id } }) : null;
  }

  async consumeChallenge(id: string, tx: Tx): Promise<boolean> {
    return (await tx.otpChallenge.updateMany({ where: { id, consumedAt: null }, data: { consumedAt: new Date() } })).count === 1;
  }

  invalidateChallenges(email: string, purpose: OtpPurpose, tx: Tx = this.db) {
    return tx.otpChallenge.updateMany({ where: { email, purpose, consumedAt: null }, data: { consumedAt: new Date() } });
  }

  revokeSessions(userId: string, exceptSessionId?: string, tx: Tx = this.db) {
    return tx.session.updateMany({
      where: { userId, revokedAt: null, id: exceptSessionId ? { not: exceptSessionId } : undefined },
      data: { revokedAt: new Date() },
    });
  }
}
