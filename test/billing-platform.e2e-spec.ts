import { NestExpressApplication } from '@nestjs/platform-express';
import { createHmac, randomUUID } from 'node:crypto';
import { BillingService } from '../src/modules/billing/billing.service';
import { client, Client, createTestApp, Session } from './helpers';

let app: NestExpressApplication;
let c: Client;
let owner: Session;
let org: string;
let admin: Session;
let orderSeq = 9000;
const realFetch = global.fetch;
const intentions: any[] = [];
let providerDown = false;

const post = (url: string, body: object = {}, s: Session = owner, o: string = org) =>
  c.call('post', url, s, o).set('Idempotency-Key', randomUUID()).send(body);
const get = (url: string, s: Session = owner, o: string = org) => c.call('get', url, s, o);
const current = async () => (await get('/subscriptions/current').expect(200)).body.data;

const FIELDS = ['amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction', 'id', 'integration_id', 'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded', 'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending', 'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success'];
const transaction = (orderId: number, amount: number, over: object = {}) => ({
  amount_cents: amount, created_at: '2026-01-01T00:00:00', currency: 'EGP', error_occured: false, has_parent_transaction: false, id: ++orderSeq,
  integration_id: 111, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
  order: { id: orderId }, owner: 1, pending: false, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true, ...over,
});
const sign = (obj: any, fields = FIELDS, secret = 'test-hmac-secret') =>
  createHmac('sha512', secret).update(fields.map((f) => String(f.split('.').reduce((o: any, k) => o?.[k], obj) ?? '')).join('')).digest('hex');
const webhook = (obj: object, hmac = sign(obj), type = 'TRANSACTION') => c.call('post', `/billing/webhooks/paymob?hmac=${hmac}`).send({ type, obj });

const checkout = async (planCode = 'PRO', interval = 'MONTHLY') => {
  const res = await post('/subscriptions/checkout', { planCode, interval, phone: '+201000000000' }).expect(201);
  return { ...res.body.data, orderId: intentions.at(-1).orderId as number };
};

beforeAll(async () => {
  global.fetch = (async (url: any, init: any) => {
    if (!String(url).startsWith('https://accept.paymob.com/')) return realFetch(url, init);
    if (providerDown) return new Response('{}', { status: 500 });
    const orderId = ++orderSeq;
    intentions.push({ orderId, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ client_secret: `cs_${orderId}`, intention_order_id: orderId }), { status: 201 });
  }) as typeof fetch;
  app = await createTestApp();
  c = client(app);
  owner = await c.signUp('payer');
  org = await c.createOrg(owner, 'Paying Org');
  admin = await c.signUp('platform');
  await c.db.user.update({ where: { id: admin.userId }, data: { isPlatformAdmin: true } });
});

afterAll(async () => {
  global.fetch = realFetch;
  await app.close();
});

describe('subscriptions and Paymob', () => {
  it('starts a trial and locks writes once it lapses', async () => {
    expect((await current()).status).toBe('TRIALING');
    await c.db.subscription.update({ where: { organizationId: org }, data: { currentPeriodEnd: new Date(Date.now() - 1000) } });
    expect((await current()).effectivePlan.code).toBe('FREE');
    const res = await post('/warehouses', { name: 'One', code: 'W1' }).expect(402);
    expect(res.body.error.code).toBe('SUBSCRIPTION_REQUIRED');
  });

  it('does not activate anything on checkout alone, and survives a provider outage', async () => {
    providerDown = true;
    await post('/subscriptions/checkout', { planCode: 'PRO', interval: 'MONTHLY', phone: '+201000000000' }).expect(502);
    providerDown = false;
    const co = await checkout();
    expect(co.checkoutUrl).toContain('/unifiedcheckout/');
    expect(intentions.at(-1).body.amount).toBe(49900);
    expect(intentions.at(-1).headers.Authorization).toBe('Token sk_test');
    expect((await current()).effectivePlan.code).toBe('FREE');
    const accountant = await c.db.invoice.findUniqueOrThrow({ where: { id: co.invoiceId } });
    expect(accountant.status).toBe('PENDING');
  });

  it('accepts only signed callbacks that match the invoice, exactly once', async () => {
    const co = await checkout();
    const paid = transaction(co.orderId, 49900);
    await webhook(paid, 'deadbeef').expect(401);
    await webhook(paid, sign(paid, FIELDS, 'wrong-secret')).expect(401);
    await webhook({ ...paid, amount_cents: 1 }, sign(paid)).expect(401);
    await c.call('post', '/billing/webhooks/paymob').send({ type: 'TRANSACTION', obj: paid }).expect(401);
    // Correctly signed but wrong amount or integration: recorded, not activated.
    await webhook(transaction(co.orderId, 100)).expect(200);
    await webhook(transaction(co.orderId, 49900, { integration_id: 999 })).expect(200);
    await webhook(transaction(co.orderId, 49900, { pending: true })).expect(200);
    expect((await current()).effectivePlan.code).toBe('FREE');

    await webhook(transaction(co.orderId, 49900, { success: false })).expect(200);
    expect((await c.db.invoice.findUniqueOrThrow({ where: { id: co.invoiceId } })).status).toBe('FAILED');

    const [a, b] = await Promise.all([webhook(paid), webhook(paid)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const sub = await current();
    expect(sub.effectivePlan.code).toBe('PRO');
    expect(sub.status).toBe('ACTIVE');
    const end = sub.currentPeriodEnd;
    await webhook(paid).expect(200);
    // A second successful charge on the same invoice must not buy a second period.
    await webhook(transaction(co.orderId, 49900)).expect(200);
    expect((await current()).currentPeriodEnd).toBe(end);
    await post('/warehouses', { name: 'Two', code: 'W2' }).expect(201);
  });

  it('extends on renewal and takes the time back on refund', async () => {
    const before = new Date((await current()).currentPeriodEnd);
    const co = await checkout();
    const paid = transaction(co.orderId, 49900);
    await webhook(paid).expect(200);
    const after = new Date((await current()).currentPeriodEnd);
    expect(after.getTime()).toBeGreaterThan(before.getTime() + 27 * 86_400_000);
    await webhook({ ...paid, is_refunded: true }).expect(200);
    const sub = await current();
    expect(new Date(sub.currentPeriodEnd).getTime()).toBe(before.getTime());
    expect(sub.effectivePlan.code).toBe('PRO');
  });

  it('keeps the subscription on a partial refund and ends the paid time once everything is returned', async () => {
    const before = new Date((await current()).currentPeriodEnd).getTime();
    const paid = transaction((await checkout()).orderId, 49900);
    await webhook(paid).expect(200);
    const paidEnd = new Date((await current()).currentPeriodEnd).getTime();
    await webhook({ ...paid, is_refunded: true, refunded_amount_cents: 10000 }).expect(200);
    expect(new Date((await current()).currentPeriodEnd).getTime()).toBe(paidEnd);
    await webhook({ ...paid, is_refunded: true, refunded_amount_cents: 49900 }).expect(200);
    expect(new Date((await current()).currentPeriodEnd).getTime()).toBe(before);
  });

  it('gives an unlimited trial, then only reading until a subscription is paid', async () => {
    const user = await c.signUp('lapse');
    const id = await c.createOrg(user, 'Lapsing Org');
    const call = (method: 'get' | 'post', url: string, body?: object) => c.call(method, url, user, id).send(body);
    for (const code of ['W0', 'W1', 'W2', 'W3', 'W4', 'W5']) await call('post', '/warehouses', { name: code, code }).expect(201);
    expect((await call('get', '/subscriptions/current').expect(200)).body.data.effectivePlan.code).toBe('TRIAL');

    await c.db.subscription.update({ where: { organizationId: id }, data: { currentPeriodEnd: new Date(Date.now() - 1000) } });
    const blocked = await call('post', '/categories', { name: 'Late' }).expect(402);
    expect(blocked.body.error.code).toBe('SUBSCRIPTION_REQUIRED');
    await call('get', '/warehouses').expect(200);
    await call('post', '/notifications/read-all').expect(200);
    await call('post', '/subscriptions/checkout', { planCode: 'BUSINESS', interval: 'MONTHLY', phone: '+201000000000' }).set('Idempotency-Key', 'lapsed-checkout-1').expect(201);
    await webhook(transaction(intentions.at(-1).orderId, 149900)).expect(200);
    await call('post', '/categories', { name: 'Late' }).expect(201);
  });

  it('stores only a masked card from token callbacks and hides billing from other roles', async () => {
    const co = await checkout();
    const token = { card_subtype: 'Visa', created_at: 'x', email: 'a@b.c', id: 5, masked_pan: 'xxxx-xxxx-xxxx-1111', merchant_id: 1, order_id: co.orderId, token: 'tok_secret' };
    const fields = ['card_subtype', 'created_at', 'email', 'id', 'masked_pan', 'merchant_id', 'order_id', 'token'];
    await webhook(token, sign(token, fields), 'TOKEN').expect(200);
    const methods = (await get('/subscriptions/payment-methods').expect(200)).body.data;
    expect(methods).toHaveLength(1);
    expect(methods[0].maskedPan).toBe('**** 1111');
    expect(JSON.stringify(methods)).not.toContain('tok_secret');
    expect((await c.db.paymentMethod.findFirstOrThrow({ where: { organizationId: org } })).tokenEncrypted).not.toContain('tok_secret');

    const viewer = await c.addMember(owner, org, 'viewer');
    await get('/subscriptions/invoices', viewer).expect(403);
    const accountant = await c.addMember(owner, org, 'accountant');
    const invoices = (await get('/subscriptions/invoices', accountant).expect(200)).body.data;
    expect(invoices.every((i: any) => i.checkoutUrl === null)).toBe(true);
    await post('/subscriptions/checkout', { planCode: 'PRO', interval: 'MONTHLY' }, accountant).expect(403);
    await get(`/subscriptions/invoices/${co.invoiceId}/pdf`).expect(200);
  });

  it('marks overdue subscriptions and expires them after the grace period', async () => {
    const billing = app.get(BillingService);
    const set = (days: number, status: 'ACTIVE' | 'PAST_DUE' = 'ACTIVE') =>
      c.db.subscription.update({ where: { organizationId: org }, data: { status, currentPeriodEnd: new Date(Date.now() - days * 86_400_000) } });
    await set(1);
    await billing.expire();
    expect((await current()).status).toBe('PAST_DUE');
    expect((await current()).effectivePlan.code).toBe('PRO');
    await set(30, 'PAST_DUE');
    await billing.expire();
    expect((await current()).status).toBe('EXPIRED');
    expect((await current()).effectivePlan.code).toBe('FREE');
  });
});

describe('platform administration', () => {
  const asAdmin = (method: 'get' | 'post' | 'patch', url: string) => c.call(method, url, admin);

  it('is closed to organization owners and does not make the admin a member', async () => {
    await c.call('get', '/platform/dashboard', owner).expect(403);
    await asAdmin('get', '/platform/dashboard').expect(200);
    await asAdmin('get', '/platform/organizations?search=Paying').expect(200);
    await asAdmin('get', `/platform/organizations/${org}`).expect(200);
    await asAdmin('get', '/platform/users').expect(200);
    await asAdmin('get', '/platform/plans').expect(200);
    await asAdmin('get', '/platform/subscriptions?status=ACTIVE&planCode=PRO').expect(200);
    await c.call('get', '/products', admin, org).expect(404);
  });

  it('reads tenant reports only under an active, owner-issued grant', async () => {
    await asAdmin('get', `/platform/organizations/${org}/reports/inventory`).expect(403);
    const grant = (await post('/organizations/current/support-access', { reason: 'Please check my stock', hours: 2 }).expect(201)).body.data;
    await asAdmin('get', `/platform/organizations/${org}/reports/inventory`).expect(200);
    expect(await c.db.auditLog.count({ where: { organizationId: org, action: 'support.report_viewed' } })).toBe(1);
    await c.call('delete', `/organizations/current/support-access/${grant.id}`, owner, org).expect(200);
    await asAdmin('get', `/platform/organizations/${org}/reports/inventory`).expect(403);
  });

  it('suspends organizations and users immediately', async () => {
    await asAdmin('patch', `/platform/organizations/${org}/status`).send({ status: 'SUSPENDED', reason: 'Abuse report' }).expect(200);
    await get('/organizations/current').expect(403);
    await asAdmin('patch', `/platform/organizations/${org}/status`).send({ status: 'ACTIVE', reason: 'Resolved now' }).expect(200);
    await asAdmin('patch', `/platform/organizations/${org}/subscription`).send({ planCode: 'BUSINESS', status: 'ACTIVE', reason: 'Goodwill credit' }).expect(200);
    expect((await current()).effectivePlan.code).toBe('BUSINESS');
    await asAdmin('patch', `/platform/users/${owner.userId}/status`).send({ status: 'SUSPENDED', reason: 'Abuse report' }).expect(200);
    expect([401, 403]).toContain((await get('/organizations/current')).status);
    await asAdmin('patch', `/platform/users/${admin.userId}/status`).send({ status: 'SUSPENDED', reason: 'self' }).expect(422);
    expect((await asAdmin('get', '/platform/audit-logs').expect(200)).body.meta.total).toBeGreaterThan(0);
  });
});

describe('free trial', () => {
  it('is granted once per account', async () => {
    const u = await c.signUp('twice');
    const first = await c.createOrg(u, 'First Org');
    const second = await c.createOrg(u, 'Second Org');
    expect((await get('/subscriptions/current', u, first).expect(200)).body.data.status).toBe('TRIALING');
    const data = (await get('/subscriptions/current', u, second).expect(200)).body.data;
    expect([data.status, data.effectivePlan.code]).toEqual(['EXPIRED', 'FREE']);
    const res = await post('/warehouses', { name: 'Nope', code: 'NOPE' }, u, second).expect(402);
    expect(res.body.error.code).toBe('SUBSCRIPTION_REQUIRED');
  });

  it('gives back the remaining days when a payment made during it is fully refunded', async () => {
    const u = await c.signUp('refunder');
    const o = await c.createOrg(u, 'Refund Org');
    const read = async () => (await get('/subscriptions/current', u, o).expect(200)).body.data;
    const trialEnd = (await read()).currentPeriodEnd;
    await post('/subscriptions/checkout', { planCode: 'PRO', interval: 'MONTHLY', phone: '+201000000000' }, u, o).expect(201);
    const paid = transaction(intentions.at(-1).orderId, 49900);
    await webhook(paid).expect(200);
    expect((await read()).status).toBe('ACTIVE');
    await webhook({ ...paid, is_refunded: true, refunded_amount_cents: 49900 }).expect(200);
    const after = await read();
    expect([after.status, after.effectivePlan.code]).toEqual(['TRIALING', 'TRIAL']);
    expect(Math.abs(new Date(after.currentPeriodEnd).getTime() - new Date(trialEnd).getTime())).toBeLessThan(5000);
  });

  it('is granted once per device, and not at all without a device id', async () => {
    const create = async (name: string, body: object) => {
      const u = await c.signUp(name);
      const res = await c.call('post', '/organizations', u).send({ name, ...body }).expect(201);
      return (await get('/subscriptions/current', u, res.body.data.organizationId).expect(200)).body.data.status;
    };
    const phone = { deviceId: 'same-phone-0001', platform: 'android' };
    expect(await create('device-a', phone)).toBe('TRIALING');
    expect(await create('device-b', phone)).toBe('EXPIRED');
    expect(await create('device-c', {})).toBe('EXPIRED');
    const claims = await c.db.trialClaim.findMany();
    expect(claims.some((x) => x.deviceHash.includes(phone.deviceId))).toBe(false);
  });
});
