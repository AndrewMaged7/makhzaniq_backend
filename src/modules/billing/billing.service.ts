import { Injectable, OnModuleInit, StreamableFile } from '@nestjs/common';
import { BillingInterval, Invoice } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { endOfRange } from '../../common/dates';
import { RequestMeta, TenantContext } from '../../common/context';
import { AppError, Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { skipTake } from '../../common/pagination';
import { env } from '../../config/env';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { JobsService } from '../../jobs/jobs.service';
import { AuditService } from '../audit/audit.service';
import { InvitationsService } from '../members/invitations.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { toPdf } from '../reports/renderers';
import { CheckoutDto, InvoiceQuery } from './billing.dto';
import { BillingLimits, FREE_PLAN, GRACE_DAYS } from './limits.service';
import { PaymobClient } from './paymob.client';
import { DEFAULT_PLANS, TRIAL_PLAN } from './plans';
import { deviceHash } from '../../common/crypto';
import type { TrialDevice } from '../organizations/organizations.service';

const DAY = 86_400_000;

/** Calendar months, clamped to the end of the month (31 Jan + 1 month = 28/29 Feb). */
export function addInterval(from: Date, interval: BillingInterval): Date {
  const months = interval === 'YEARLY' ? 12 : 1;
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}

@Injectable()
export class BillingService implements OnModuleInit {
  constructor(
    private readonly db: PrismaService,
    private readonly limits: BillingLimits,
    private readonly paymob: PaymobClient,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsDispatcher,
    private readonly organizations: OrganizationsService,
    private readonly invitations: InvitationsService,
  ) {}

  async onModuleInit() {
    await this.db.subscriptionPlan.createMany({ data: DEFAULT_PLANS, skipDuplicates: true });
    this.organizations.onCreate((organizationId, tx, device) => this.startSubscription(organizationId, tx, device));
    this.invitations.memberLimit = (organizationId, tx) => this.limits.assertCanAdd(organizationId, 'members', tx);
    this.invitations.onAccepted = async (invitation, memberName, tx) => {
      await this.notifications.emit(
        { organizationId: invitation.organizationId, type: 'EMPLOYEE', title: 'Invitation accepted', body: `${memberName} joined your organization`, eventKey: `invite-accepted:${invitation.id}`, userIds: [invitation.invitedById] },
        tx,
      );
    };
    this.jobs.schedule(3_600_000, () => this.expire());
  }

  /**
   * The trial needs both an account and a device that never had one. Runs while the creator's row is
   * locked; the unique device hash settles races between different accounts.
   */
  private async startSubscription(organizationId: string, tx: Tx, device?: TrialDevice) {
    let trialEnd = await this.limits.firstTrialEnd(organizationId, tx);
    if (trialEnd) {
      const claimed = device
        ? await tx.trialClaim.createMany({
            skipDuplicates: true,
            data: [{ deviceHash: deviceHash(device.platform, device.deviceId), platform: device.platform, userId: device.userId, organizationId }],
          })
        : { count: 0 };
      if (!claimed.count) trialEnd = null;
    }
    const plan = await tx.subscriptionPlan.findUniqueOrThrow({ where: { code: trialEnd ? TRIAL_PLAN : FREE_PLAN } });
    await tx.subscription.create({
      data: {
        organizationId, planId: plan.id, status: trialEnd ? 'TRIALING' : 'EXPIRED', currentPeriodStart: new Date(),
        currentPeriodEnd: trialEnd ?? new Date(), trialEndsAt: trialEnd,
      },
    });
  }

  plans() {
    return this.db.subscriptionPlan.findMany({ where: { active: true, code: { not: FREE_PLAN } }, orderBy: { priceMonthly: 'asc' } });
  }

  async current(t: TenantContext) {
    const [{ plan, subscription }, usage] = await Promise.all([this.limits.effectivePlan(t.organizationId), this.limits.usage(t.organizationId)]);
    const pendingPlan = subscription?.pendingPlanId ? await this.db.subscriptionPlan.findUnique({ where: { id: subscription.pendingPlanId } }) : null;
    return {
      effectivePlan: plan,
      status: subscription?.status ?? 'ACTIVE',
      interval: subscription?.interval ?? null,
      currentPeriodStart: subscription?.currentPeriodStart ?? null,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      pendingPlan: pendingPlan?.code ?? null,
      usage,
      limits: { warehouses: plan.maxWarehouses, members: plan.maxMembers, products: plan.maxProducts },
      paymentsEnabled: this.paymob.enabled,
      renewal: 'MANUAL',
    };
  }

  async checkout(t: TenantContext, dto: CheckoutDto, meta: RequestMeta) {
    const plan = await this.db.subscriptionPlan.findFirst({ where: { code: dto.planCode, active: true } });
    if (!plan) throw Errors.invalid('INVALID_PLAN', 'Unknown plan');
    const amountMinor = dto.interval === 'YEARLY' ? plan.priceYearly : plan.priceMonthly;
    if (amountMinor <= 0) throw Errors.invalid('PLAN_NOT_PAYABLE', 'This plan cannot be purchased');

    const usage = await this.limits.usage(t.organizationId);
    const over = (['warehouses', 'members', 'products'] as const).filter((r) => {
      const max = { warehouses: plan.maxWarehouses, members: plan.maxMembers, products: plan.maxProducts }[r];
      return max !== null && usage[r] > max;
    });
    if (over.length) throw Errors.conflict('PLAN_LIMIT_EXCEEDED', 'Current usage does not fit in this plan', { resources: over, usage });

    const sub = await this.db.subscription.findUnique({ where: { organizationId: t.organizationId }, include: { plan: true } });
    const end = sub?.currentPeriodEnd?.getTime() ?? 0;
    // A cheaper plan never replaces paid time early: outside the renewal window it is only scheduled.
    if (sub?.status === 'ACTIVE' && plan.priceMonthly < sub.plan.priceMonthly && end - Date.now() > GRACE_DAYS * DAY) {
      await this.db.$transaction(async (tx) => {
        await tx.subscription.update({ where: { id: sub.id }, data: { pendingPlanId: plan.id } });
        await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'subscription.downgrade_scheduled', entity: 'subscription', entityId: sub.id, metadata: { plan: plan.code } }, meta, tx);
      });
      return { type: 'DOWNGRADE_SCHEDULED' as const, plan: plan.code, effectiveAt: sub.currentPeriodEnd };
    }

    if (!this.paymob.enabled) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payments are not configured');
    const [user, org] = await Promise.all([
      this.db.user.findUniqueOrThrow({ where: { id: t.userId } }),
      this.db.organization.findUniqueOrThrow({ where: { id: t.organizationId } }),
    ]);
    if (plan.currency !== org.currency && plan.currency !== 'EGP') throw Errors.invalid('INVALID_CURRENCY', 'Unsupported billing currency');
    const phone = dto.phone ?? user.phone ?? org.phone;
    if (!phone) throw Errors.invalid('PHONE_REQUIRED', 'A phone number is required for payment');

    const now = new Date();
    const invoice = await this.db.invoice.create({
      data: {
        organizationId: t.organizationId, planId: plan.id, interval: dto.interval, amountMinor, currency: plan.currency, createdById: t.userId,
        number: `INV-${now.toISOString().slice(0, 7).replace('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`,
      },
    });
    const [firstName, ...rest] = user.name.trim().split(/\s+/);
    let intention: { orderId: string; checkoutUrl: string };
    try {
      // Outside any database transaction: no locks are held while the provider answers.
      intention = await this.paymob.createIntention({
        amountMinor, currency: plan.currency, reference: invoice.number, itemName: `${plan.name} (${dto.interval.toLowerCase()})`,
        customer: { firstName, lastName: rest.join(' ') || firstName, email: user.email, phone },
      });
    } catch (e) {
      await this.db.invoice.update({ where: { id: invoice.id }, data: { status: 'VOID' } });
      throw e;
    }
    await this.db.invoice.update({ where: { id: invoice.id }, data: { providerOrderId: intention.orderId, checkoutUrl: intention.checkoutUrl } });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'subscription.checkout_started', entity: 'invoice', entityId: invoice.id, metadata: { plan: plan.code, interval: dto.interval, amountMinor } }, meta);
    return { type: 'CHECKOUT' as const, invoiceId: invoice.id, number: invoice.number, amountMinor, currency: plan.currency, checkoutUrl: intention.checkoutUrl };
  }

  async setCancel(t: TenantContext, cancel: boolean, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const sub = await tx.subscription.findUnique({ where: { organizationId: t.organizationId }, include: { plan: true } });
      if (!sub || sub.plan.code === FREE_PLAN || !['ACTIVE', 'TRIALING', 'PAST_DUE'].includes(sub.status)) {
        throw Errors.conflict('NO_ACTIVE_SUBSCRIPTION', 'There is no paid subscription to change');
      }
      await tx.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: cancel, pendingPlanId: null } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: cancel ? 'subscription.cancel_scheduled' : 'subscription.resumed', entity: 'subscription', entityId: sub.id }, meta, tx);
      return { cancelAtPeriodEnd: cancel, currentPeriodEnd: sub.currentPeriodEnd };
    });
  }

  private invoiceView(t: TenantContext, i: Invoice & { plan: { code: string; name: string } }) {
    return {
      id: i.id, number: i.number, plan: i.plan.code, planName: i.plan.name, interval: i.interval, amountMinor: i.amountMinor, currency: i.currency,
      status: i.status, paidAt: i.paidAt, periodStart: i.periodStart, periodEnd: i.periodEnd, createdAt: i.createdAt,
      checkoutUrl: i.status === 'PENDING' && t.permissions.has('subscription.manage') ? i.checkoutUrl : null,
    };
  }

  async invoices(t: TenantContext, q: InvoiceQuery) {
    const where = {
      organizationId: t.organizationId, status: q.status,
      createdAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOfRange(q.to) : undefined },
    };
    const [rows, total] = await Promise.all([
      this.db.invoice.findMany({ where, include: { plan: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      this.db.invoice.count({ where }),
    ]);
    return new Paged(rows.map((r) => this.invoiceView(t, r)), { page: q.page, limit: q.limit, total });
  }

  private async findInvoice(t: TenantContext, id: string) {
    const i = await this.db.invoice.findFirst({ where: { id, organizationId: t.organizationId }, include: { plan: true, organization: true } });
    if (!i) throw Errors.notFound();
    return i;
  }

  async invoice(t: TenantContext, id: string) {
    return this.invoiceView(t, await this.findInvoice(t, id));
  }

  async invoicePdf(t: TenantContext, id: string) {
    const i = await this.findInvoice(t, id);
    const pdf = await toPdf(`Invoice ${i.number}`, [{
      organization: i.organization.name, taxNumber: i.organization.taxNumber, plan: i.plan.name, interval: i.interval,
      amount: `${(i.amountMinor / 100).toFixed(2)} ${i.currency}`, status: i.status, paidAt: i.paidAt, periodStart: i.periodStart, periodEnd: i.periodEnd,
    }]);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${i.number}.pdf"` });
  }

  async paymentMethods(t: TenantContext) {
    const rows = await this.db.paymentMethod.findMany({ where: { organizationId: t.organizationId }, orderBy: { createdAt: 'desc' } });
    return rows.map((m) => ({ id: m.id, brand: m.brand, maskedPan: m.maskedPan, isDefault: m.isDefault, createdAt: m.createdAt }));
  }

  async setDefaultMethod(t: TenantContext, id: string) {
    await this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      if (!(await tx.paymentMethod.findFirst({ where: { id, organizationId: t.organizationId } }))) throw Errors.notFound();
      await tx.paymentMethod.updateMany({ where: { organizationId: t.organizationId }, data: { isDefault: false } });
      await tx.paymentMethod.updateMany({ where: { id, organizationId: t.organizationId }, data: { isDefault: true } });
    });
    return { id, isDefault: true };
  }

  async removeMethod(t: TenantContext, id: string, meta: RequestMeta) {
    const { count } = await this.db.paymentMethod.deleteMany({ where: { id, organizationId: t.organizationId } });
    if (!count) throw Errors.notFound();
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'payment_method.removed', entity: 'payment_method', entityId: id }, meta);
    return { id };
  }

  /** Hourly. Limits are also evaluated on every request, so a late run never grants extra access. */
  async expire() {
    const now = new Date();
    const notify = (organizationId: string, key: string, title: string, body: string) =>
      this.notifications.emit({ organizationId, type: 'SUBSCRIPTION', title, body, eventKey: key, permission: 'subscription.manage' });
    const move = async (
      where: object,
      data: { status: 'EXPIRED' | 'CANCELLED' | 'PAST_DUE' },
      title: string,
      body: string,
    ) => {
      for (const s of await this.db.subscription.findMany({ where })) {
        const { count } = await this.db.subscription.updateMany({ where: { id: s.id, ...where }, data });
        if (count) await notify(s.organizationId, `sub-${data.status}:${s.id}:${s.currentPeriodEnd?.toISOString()}`, title, body);
      }
    };
    await move({ status: 'TRIALING', currentPeriodEnd: { lt: now } }, { status: 'EXPIRED' }, 'Trial ended', 'Your free trial ended. Subscribe to continue; your data is safe and read-only until then.');
    await move({ status: { in: ['ACTIVE', 'PAST_DUE'] }, cancelAtPeriodEnd: true, currentPeriodEnd: { lt: now } }, { status: 'CANCELLED' }, 'Subscription cancelled', 'Your subscription ended. Subscribe to continue; your data is read-only until then.');
    await move({ status: 'ACTIVE', cancelAtPeriodEnd: false, currentPeriodEnd: { lt: now } }, { status: 'PAST_DUE' }, 'Renewal due', `Renew within ${GRACE_DAYS} days to keep your plan.`);
    await move({ status: 'PAST_DUE', currentPeriodEnd: { lt: new Date(now.getTime() - GRACE_DAYS * DAY) } }, { status: 'EXPIRED' }, 'Subscription expired', 'Subscribe to continue; your data is read-only until then.');
    const soon = await this.db.subscription.findMany({ where: { status: { in: ['ACTIVE', 'TRIALING'] }, currentPeriodEnd: { gte: now, lt: new Date(now.getTime() + 3 * DAY) } } });
    for (const s of soon) {
      await notify(s.organizationId, `sub-reminder:${s.id}:${s.currentPeriodEnd!.toISOString()}`, 'Subscription ending soon', `Your current period ends on ${s.currentPeriodEnd!.toISOString().slice(0, 10)}.`);
    }
  }
}
