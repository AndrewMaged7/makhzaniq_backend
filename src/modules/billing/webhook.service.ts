import { Injectable, Logger } from '@nestjs/common';
import { Invoice, Prisma } from '@prisma/client';
import { encrypt, sha256 } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { addInterval } from './billing.service';
import { TRIAL_PLAN } from './plans';
import { BillingLimits, GRACE_DAYS } from './limits.service';
import { PaymobClient } from './paymob.client';

type Obj = Record<string, any>;

/**
 * The only path that can mark an invoice as paid. Trust comes from the HMAC alone: invoices are matched
 * by order id (which the HMAC covers), never by the unsigned merchant reference.
 */
@Injectable()
export class PaymobWebhookService {
  private readonly log = new Logger('PaymobWebhook');

  constructor(
    private readonly db: PrismaService,
    private readonly paymob: PaymobClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsDispatcher,
    private readonly limits: BillingLimits,
  ) {}

  async handle(body: Obj, hmac: string | undefined) {
    const kind = body?.type;
    if ((kind !== 'TRANSACTION' && kind !== 'TOKEN') || typeof body.obj !== 'object' || !body.obj) {
      throw new AppError(400, 'BAD_REQUEST', 'Unsupported callback');
    }
    if (!hmac || !this.paymob.verify(kind, body.obj, hmac)) throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid signature');
    if (kind === 'TOKEN') await this.token(body.obj);
    else await this.transaction(body.obj);
    return { received: true };
  }

  private async token(o: Obj) {
    const invoice = await this.db.invoice.findUnique({ where: { providerOrderId: String(o.order_id) } });
    if (!invoice || !o.token) return;
    const token = String(o.token);
    await this.db.paymentMethod.createMany({
      skipDuplicates: true,
      data: [{
        organizationId: invoice.organizationId, tokenEncrypted: encrypt(token), tokenHash: sha256(token),
        // Only the last four digits are kept.
        maskedPan: `**** ${String(o.masked_pan ?? '').replace(/\D/g, '').slice(-4)}`, brand: String(o.card_subtype ?? 'CARD').slice(0, 30),
      }],
    });
  }

  private async transaction(o: Obj) {
    const found = await this.db.invoice.findUnique({ where: { providerOrderId: String(o.order?.id) } });
    if (!found) {
      this.log.warn(`Callback for unknown order`);
      return;
    }
    const truthy = (v: unknown) => String(v) === 'true';
    // The refunded total is part of the key: a partial refund followed by the rest reports the same flags twice.
    const eventKey = `paymob:${o.id}:${o.success}:${o.pending}:${o.is_refunded}:${o.is_voided}:${Number(o.refunded_amount_cents) || 0}`;
    await this.db.$transaction(async (tx) => {
      await lockOrganization(tx, found.organizationId);
      const { count } = await tx.paymentEvent.createMany({ skipDuplicates: true, data: [{ eventKey, payloadHash: sha256(JSON.stringify(o)) }] });
      if (!count) return; // duplicate delivery
      const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: found.id } });

      if (truthy(o.is_refunded) || truthy(o.is_voided)) return this.refund(invoice, o, tx);
      if (truthy(o.pending) || truthy(o.is_auth) || truthy(o.has_parent_transaction)) return;
      if (!truthy(o.success)) return this.failed(invoice, o, tx);

      if (Number(o.amount_cents) !== invoice.amountMinor || o.currency !== invoice.currency || !this.paymob.integrationAllowed(o.integration_id)) {
        this.log.error(`Payment does not match invoice ${invoice.number}`);
        return this.record(invoice, 'payment.mismatch', o, tx);
      }
      if (invoice.status === 'PAID' || invoice.status === 'REFUNDED') {
        this.log.error(`Second successful charge for invoice ${invoice.number}: refund it manually`);
        return this.record(invoice, 'payment.duplicate_charge', o, tx);
      }
      // Callbacks can arrive out of order: a transaction already reported as refunded buys nothing.
      if (await tx.paymentEvent.findUnique({ where: { eventKey: `paymob-refunded:${o.id}` } })) return;
      await this.activate(invoice, String(o.id), tx);
    });
  }

  private record(invoice: Invoice, action: string, o: Obj, tx: Tx, refundedCents?: number) {
    return this.audit.log({ organizationId: invoice.organizationId, action, entity: 'invoice', entityId: invoice.id, metadata: { transactionId: String(o.id), amountCents: Number(o.amount_cents), ...(refundedCents === undefined ? {} : { refundedCents }) } }, {}, tx);
  }

  private async failed(invoice: Invoice, o: Obj, tx: Tx) {
    // The customer may retry on the same order, so FAILED can still become PAID.
    if (invoice.status !== 'PENDING' && invoice.status !== 'FAILED') return;
    await tx.invoice.update({ where: { id: invoice.id }, data: { status: 'FAILED' } });
    await this.record(invoice, 'payment.failed', o, tx);
    await this.notifications.emit(
      { organizationId: invoice.organizationId, type: 'PAYMENT_FAILED', title: 'Payment failed', body: `Payment for invoice ${invoice.number} was declined`, eventKey: `payment-failed:${o.id}`, permission: 'subscription.manage', resourceType: 'invoice', resourceId: invoice.id },
      tx,
    );
  }

  private async activate(invoice: Invoice, transactionId: string, tx: Tx) {
    const sub = await tx.subscription.findUniqueOrThrow({ where: { organizationId: invoice.organizationId } });
    const now = new Date();
    const end = sub.currentPeriodEnd;
    const renewing = sub.status === 'ACTIVE' || sub.status === 'PAST_DUE';
    // Renewal (same plan, or the scheduled downgrade) continues from the paid end; a plan change starts now.
    const extend = renewing && !!end && (sub.planId === invoice.planId || sub.pendingPlanId === invoice.planId) && end.getTime() > now.getTime() - GRACE_DAYS * 86_400_000;
    const periodStart = extend ? end : now;
    const periodEnd = addInterval(periodStart, invoice.interval);
    await tx.invoice.update({ where: { id: invoice.id }, data: { status: 'PAID', paidAt: now, providerTransactionId: transactionId, periodStart, periodEnd } });
    await tx.subscription.update({
      where: { id: sub.id },
      data: {
        planId: invoice.planId, interval: invoice.interval, status: 'ACTIVE', pendingPlanId: null, cancelAtPeriodEnd: false,
        currentPeriodStart: extend ? sub.currentPeriodStart : now, currentPeriodEnd: periodEnd,
      },
    });
    await this.audit.log({ organizationId: invoice.organizationId, action: 'payment.succeeded', entity: 'invoice', entityId: invoice.id, metadata: { transactionId, periodEnd: periodEnd.toISOString() } }, {}, tx);
    await this.notifications.emit(
      { organizationId: invoice.organizationId, type: 'SUBSCRIPTION', title: 'Payment received', body: `Invoice ${invoice.number} was paid`, eventKey: `paid:${invoice.id}`, permission: 'subscription.manage', resourceType: 'invoice', resourceId: invoice.id },
      tx,
    );
  }

  private async refund(invoice: Invoice, o: Obj, tx: Tx) {
    // On a refunded payment `amount_cents` stays the original charge; the money returned is in `refunded_amount_cents`.
    const returned = String(o.is_voided) === 'true' ? invoice.amountMinor : Number(o.refunded_amount_cents) || Number(o.amount_cents);
    if (returned < invoice.amountMinor) return this.record(invoice, 'payment.partially_refunded', o, tx, returned);
    await tx.paymentEvent.createMany({ skipDuplicates: true, data: [{ eventKey: `paymob-refunded:${o.id}`, payloadHash: sha256(JSON.stringify(o)) }] });
    if (invoice.status !== 'PAID' || invoice.providerTransactionId !== String(o.id)) return;
    await tx.invoice.update({ where: { id: invoice.id }, data: { status: 'REFUNDED' } });
    const sub = await tx.subscription.findUnique({ where: { organizationId: invoice.organizationId } });
    // Take back exactly the time this invoice bought, if it is the latest one.
    if (sub && invoice.periodEnd && invoice.periodStart && sub.currentPeriodEnd?.getTime() === invoice.periodEnd.getTime()) {
      const over = invoice.periodStart.getTime() <= Date.now();
      let data: Prisma.SubscriptionUncheckedUpdateInput = { currentPeriodEnd: invoice.periodStart };
      if (over) {
        // Paying during the free trial must not cost the customer the rest of it.
        const trialEnd = sub.trialEndsAt;
        if (trialEnd && trialEnd.getTime() > Date.now()) {
          const trial = await tx.subscriptionPlan.findUniqueOrThrow({ where: { code: TRIAL_PLAN } });
          data = { planId: trial.id, status: 'TRIALING', currentPeriodEnd: trialEnd, pendingPlanId: null, cancelAtPeriodEnd: false };
        } else {
          data = { currentPeriodEnd: new Date(), status: 'EXPIRED' };
        }
      }
      await tx.subscription.update({ where: { id: sub.id }, data });
    }
    await this.record(invoice, 'payment.refunded', o, tx);
  }
}
