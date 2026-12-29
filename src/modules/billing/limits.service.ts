import { Injectable } from '@nestjs/common';
import { Subscription, SubscriptionPlan } from '@prisma/client';
import { AppError } from '../../common/errors';
import { env } from '../../config/env';
import { PrismaService, Tx } from '../../database/prisma.service';

export type Resource = 'warehouses' | 'members' | 'products';
export const GRACE_DAYS = 7;
export const FREE_PLAN = 'FREE';

@Injectable()
export class BillingLimits {
  constructor(private readonly db: PrismaService) {}

  /**
   * What applies right now. Expiry is evaluated here, not only by the background job.
   * The trial is unlimited; without a trial or a paid period the organization is `lapsed` (read-only).
   */
  async effectivePlan(organizationId: string, tx: Tx = this.db): Promise<{ plan: SubscriptionPlan; subscription: Subscription | null; lapsed: boolean }> {
    const s = await tx.subscription.findUnique({ where: { organizationId }, include: { plan: true } });
    const end = s?.currentPeriodEnd?.getTime() ?? Infinity;
    const now = Date.now();
    if (s && s.status === 'TRIALING' && end > now) {
      return { plan: { ...s.plan, code: 'TRIAL', name: 'Free trial', maxWarehouses: null, maxMembers: null, maxProducts: null }, subscription: s, lapsed: false };
    }
    const paid =
      !!s && s.plan.code !== FREE_PLAN && (s.status === 'ACTIVE' || s.status === 'PAST_DUE') && end + (s.cancelAtPeriodEnd ? 0 : GRACE_DAYS * 86_400_000) > now;
    const plan = paid ? s.plan : await tx.subscriptionPlan.findUniqueOrThrow({ where: { code: FREE_PLAN } });
    return { plan, subscription: s, lapsed: !paid };
  }

  /** The account half of the trial rule: only the first organization a user ever created may get one. */
  async firstTrialEnd(organizationId: string, tx: Tx): Promise<Date | null> {
    if (env.trialDays <= 0) return null;
    const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { createdById: true, createdAt: true } });
    const earlier = await tx.organization.count({ where: { createdById: org.createdById, id: { not: organizationId }, createdAt: { lte: org.createdAt } } });
    return earlier ? null : new Date(org.createdAt.getTime() + env.trialDays * 86_400_000);
  }

  async usage(organizationId: string, tx: Tx = this.db) {
    // Sequential on purpose: inside a transaction all queries share one connection.
    const warehouses = await tx.warehouse.count({ where: { organizationId, status: { not: 'ARCHIVED' } } });
    const members = await tx.membership.count({ where: { organizationId, status: { not: 'REMOVED' } } });
    const invitations = await tx.invitation.count({ where: { organizationId, status: 'PENDING', expiresAt: { gt: new Date() } } });
    const products = await tx.product.count({ where: { organizationId, status: { not: 'ARCHIVED' } } });
    return { warehouses, members: members + invitations, products };
  }

  /** Call inside a transaction that already holds the organization lock, before creating the record. */
  async assertCanAdd(organizationId: string, resource: Resource, tx: Tx) {
    const { plan } = await this.effectivePlan(organizationId, tx);
    const max = { warehouses: plan.maxWarehouses, members: plan.maxMembers, products: plan.maxProducts }[resource];
    if (max === null) return;
    const used = (await this.usage(organizationId, tx))[resource];
    if (used >= max) {
      throw new AppError(403, 'PLAN_LIMIT_REACHED', `Your ${plan.name} plan allows ${max} ${resource}`, { resource, limit: max, used, plan: plan.code });
    }
  }
}
