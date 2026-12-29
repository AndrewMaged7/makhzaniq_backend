import { endOfRange } from '../../common/dates';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequestMeta } from '../../common/context';
import { AppError, Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { contains, orderBy, skipTake } from '../../common/pagination';
import { lockOrganization, PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BillingLimits } from '../billing/limits.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { CreatePlanDto, OrgQuery, OverrideSubscriptionDto, PlanFields, PlatformAuditQuery, StatusChangeDto, SubscriptionQuery, UserQuery } from './platform.dto';

/** Platform views expose account and billing metadata only, never an organization's business records. */
@Injectable()
export class PlatformService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly limits: BillingLimits,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  async dashboard() {
    const [organizations, users, subscriptions, revenue, plans, newOrganizations] = await Promise.all([
      this.db.organization.groupBy({ by: ['status'], _count: true }),
      this.db.user.groupBy({ by: ['status'], _count: true }),
      this.db.subscription.groupBy({ by: ['status', 'planId'], _count: true }),
      this.db.invoice.groupBy({ by: ['currency'], where: { status: 'PAID' }, _sum: { amountMinor: true }, _count: true }),
      this.db.subscriptionPlan.findMany({ select: { id: true, code: true } }),
      this.db.organization.count({ where: { createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } }),
    ]);
    return {
      organizations: organizations.map((o) => ({ status: o.status, count: o._count })),
      newOrganizationsLast30Days: newOrganizations,
      users: users.map((u) => ({ status: u.status, count: u._count })),
      subscriptions: subscriptions.map((s) => ({ status: s.status, plan: plans.find((p) => p.id === s.planId)?.code, count: s._count })),
      paidInvoices: revenue.map((r) => ({ currency: r.currency, count: r._count, amountMinor: r._sum.amountMinor ?? 0 })),
    };
  }

  async organizations(q: OrgQuery) {
    const where: Prisma.OrganizationWhereInput = { status: q.status, ...(q.search ? { OR: [{ name: contains(q.search) }, { email: contains(q.search) }] } : {}) };
    const [rows, total] = await Promise.all([
      this.db.organization.findMany({
        where,
        orderBy: orderBy(q, ['createdAt', 'name'] as const, 'createdAt'),
        ...skipTake(q),
        select: { id: true, name: true, status: true, createdAt: true, subscriptions: { select: { status: true, plan: { select: { code: true } } } } },
      }),
      this.db.organization.count({ where }),
    ]);
    return new Paged(
      rows.map(({ subscriptions, ...o }) => ({ ...o, plan: subscriptions?.plan.code ?? null, subscriptionStatus: subscriptions?.status ?? null })),
      { page: q.page, limit: q.limit, total },
    );
  }

  async organization(id: string) {
    const o = await this.db.organization.findUnique({
      where: { id },
      select: { id: true, name: true, businessType: true, email: true, phone: true, status: true, currency: true, createdAt: true },
    });
    if (!o) throw Errors.notFound();
    const [owners, usage, subscription, invoices] = await Promise.all([
      this.db.membership.findMany({ where: { organizationId: id, status: 'ACTIVE', role: { key: 'owner' } }, select: { user: { select: { id: true, name: true, email: true } } } }),
      this.limits.usage(id),
      this.db.subscription.findUnique({ where: { organizationId: id }, include: { plan: true } }),
      this.db.invoice.findMany({ where: { organizationId: id }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, number: true, status: true, amountMinor: true, currency: true, createdAt: true, paidAt: true } }),
    ]);
    return { ...o, owners: owners.map((m) => m.user), usage, subscription, invoices };
  }

  async setOrganizationStatus(adminId: string, id: string, dto: StatusChangeDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, id);
      const o = await tx.organization.findUnique({ where: { id } });
      if (!o) throw Errors.notFound();
      if (o.status !== 'ACTIVE' && o.status !== 'SUSPENDED') throw Errors.conflict('INVALID_STATE', 'This organization is being deleted');
      await tx.organization.update({ where: { id }, data: { status: dto.status } });
      await this.audit.log({ organizationId: id, actorUserId: adminId, action: 'platform.organization_status', entity: 'organization', entityId: id, metadata: { from: o.status, to: dto.status, reason: dto.reason } }, meta, tx);
      await this.notifications.emit(
        { organizationId: id, type: 'SECURITY', title: dto.status === 'SUSPENDED' ? 'Organization suspended' : 'Organization reactivated', body: dto.reason, eventKey: `org-status:${id}:${Date.now()}`, permission: 'organization.update' },
        tx,
      );
      return { id, status: dto.status };
    });
  }

  async users(q: UserQuery) {
    const where: Prisma.UserWhereInput = { status: q.status, ...(q.search ? { OR: [{ name: contains(q.search) }, { email: contains(q.search) }] } : {}) };
    const [rows, total] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: orderBy(q, ['createdAt', 'name', 'email'] as const, 'createdAt'),
        ...skipTake(q),
        select: { id: true, name: true, email: true, status: true, isPlatformAdmin: true, createdAt: true, verifiedAt: true, _count: { select: { memberships: true } } },
      }),
      this.db.user.count({ where }),
    ]);
    return new Paged(rows.map(({ _count, ...u }) => ({ ...u, organizations: _count.memberships })), { page: q.page, limit: q.limit, total });
  }

  async setUserStatus(adminId: string, id: string, dto: StatusChangeDto, meta: RequestMeta) {
    if (id === adminId) throw Errors.forbidden('You cannot change your own status');
    return this.db.$transaction(async (tx) => {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) throw Errors.notFound();
      if (u.isPlatformAdmin) throw Errors.forbidden('Administrator accounts are managed from the server');
      if (u.status === 'PENDING') throw Errors.conflict('INVALID_STATE', 'This account is not verified yet');
      await tx.user.update({ where: { id }, data: { status: dto.status } });
      if (dto.status === 'SUSPENDED') await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log({ actorUserId: adminId, action: 'platform.user_status', entity: 'user', entityId: id, metadata: { from: u.status, to: dto.status, reason: dto.reason } }, meta, tx);
      return { id, status: dto.status };
    });
  }

  plans() {
    return this.db.subscriptionPlan.findMany({ orderBy: { priceMonthly: 'asc' } });
  }

  async createPlan(adminId: string, dto: CreatePlanDto, meta: RequestMeta) {
    const plan = await this.db.subscriptionPlan.create({ data: { ...dto } });
    await this.audit.log({ actorUserId: adminId, action: 'platform.plan_created', entity: 'plan', entityId: plan.id, metadata: { code: plan.code } }, meta);
    return plan;
  }

  async updatePlan(adminId: string, id: string, dto: PlanFields, meta: RequestMeta) {
    const before = await this.db.subscriptionPlan.findUnique({ where: { id } });
    if (!before) throw Errors.notFound();
    if (before.code === 'FREE' && (dto.active === false || dto.priceMonthly || dto.priceYearly)) {
      throw new AppError(409, 'INVALID_STATE', 'The free plan must stay active and free');
    }
    const plan = await this.db.subscriptionPlan.update({ where: { id }, data: { ...dto } });
    await this.audit.log({ actorUserId: adminId, action: 'platform.plan_updated', entity: 'plan', entityId: id, metadata: JSON.parse(JSON.stringify({ before, changes: dto })) }, meta);
    return plan;
  }

  async overrideSubscription(adminId: string, organizationId: string, dto: OverrideSubscriptionDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      const sub = await tx.subscription.findUnique({ where: { organizationId }, include: { plan: true } });
      if (!sub) throw Errors.notFound();
      const plan = await tx.subscriptionPlan.findUnique({ where: { code: dto.planCode } });
      if (!plan) throw Errors.invalid('INVALID_PLAN', 'Unknown plan');
      const currentPeriodEnd = dto.currentPeriodEnd ? new Date(dto.currentPeriodEnd) : null;
      await tx.subscription.update({ where: { id: sub.id }, data: { planId: plan.id, status: dto.status, currentPeriodEnd, pendingPlanId: null, cancelAtPeriodEnd: false } });
      await this.audit.log(
        {
          organizationId, actorUserId: adminId, action: 'platform.subscription_override', entity: 'subscription', entityId: sub.id,
          metadata: { reason: dto.reason, from: { plan: sub.plan.code, status: sub.status }, to: { plan: plan.code, status: dto.status, currentPeriodEnd: currentPeriodEnd?.toISOString() ?? null } },
        },
        meta,
        tx,
      );
      return { organizationId, plan: plan.code, status: dto.status, currentPeriodEnd };
    });
  }

  async subscriptions(q: SubscriptionQuery) {
    const where: Prisma.SubscriptionWhereInput = {
      status: q.status,
      ...(q.planCode ? { plan: { code: q.planCode } } : {}),
      ...(q.search ? { organization: { name: contains(q.search) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.subscription.findMany({
        where, include: { plan: { select: { code: true, name: true } }, organization: { select: { id: true, name: true, status: true } } },
        orderBy: [{ currentPeriodEnd: 'asc' }, { id: 'asc' }], ...skipTake(q),
      }),
      this.db.subscription.count({ where }),
    ]);
    return new Paged(
      rows.map((s) => ({
        id: s.id, organization: s.organization, plan: s.plan, status: s.status, interval: s.interval,
        currentPeriodEnd: s.currentPeriodEnd, cancelAtPeriodEnd: s.cancelAtPeriodEnd,
      })),
      { page: q.page, limit: q.limit, total },
    );
  }

  /** Platform and support actions only; an organization's own activity stays inside the organization. */
  async auditLogs(q: PlatformAuditQuery) {
    const where: Prisma.AuditLogWhereInput = {
      organizationId: q.organizationId,
      actorUserId: q.actorUserId,
      action: q.action,
      createdAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOfRange(q.to) : undefined },
      OR: [{ action: { startsWith: 'platform.' } }, { action: { startsWith: 'support.' } }],
    };
    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      this.db.auditLog.count({ where }),
    ]);
    return new Paged(rows, { page: q.page, limit: q.limit, total });
  }
}
