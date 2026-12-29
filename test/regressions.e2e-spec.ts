/** One test per finding of the pre-release security review. */
import { NestExpressApplication } from '@nestjs/platform-express';
import { createHmac, randomUUID } from 'node:crypto';
import { client, Client, createTestApp, PASSWORD, Session } from './helpers';

let app: NestExpressApplication;
let c: Client;
let owner: Session;
let org: string;
let a: string;
let b: string;
let product: string;

const post = (url: string, body: object = {}, s: Session = owner) => c.call('post', url, s, org).set('Idempotency-Key', randomUUID()).send(body);

beforeAll(async () => {
  app = await createTestApp();
  c = client(app);
  owner = await c.signUp('reg-owner');
  org = await c.createOrg(owner, 'Regression Org');
  a = (await post('/warehouses', { name: 'A side', code: 'AA' }).expect(201)).body.data.id;
  b = (await post('/warehouses', { name: 'B side', code: 'BB' }).expect(201)).body.data.id;
  product = (await post('/products', { name: 'Bolt', sku: 'B-1', openingStock: { warehouseId: b, quantity: 5 } }).expect(201)).body.data.id;
});

afterAll(() => app.close());

it('cannot lose the last owner by changing the casing of an id', async () => {
  const me = await c.db.membership.findFirstOrThrow({ where: { organizationId: org, userId: owner.userId } });
  await post('/organizations/current/transfer-ownership', { membershipId: me.id.toUpperCase(), password: PASSWORD }).expect(422);
  await c.call('patch', `/members/${me.id.toUpperCase()}`, owner, org).send({ status: 'SUSPENDED' }).expect((r) => expect(r.status).toBeGreaterThanOrEqual(403));
  expect(await c.db.membership.count({ where: { organizationId: org, status: 'ACTIVE', role: { key: 'owner' } } })).toBe(1);
});

it('resends a code only for the caller’s own registration attempt', async () => {
  const email = `victim-${Date.now()}@example.com`;
  const register = (password: string) =>
    c.call('post', '/auth/register').send({ name: 'Someone', email, password, acceptTerms: true, termsVersion: '1' }).expect(201);
  const victim = (await register('Victim-Passw0rd')).body.data.challengeId;
  await register('Attacker-Passw0rd');
  const again = (await c.call('post', '/auth/resend-otp').send({ email, challengeId: victim }).expect(200)).body.data.challengeId;
  await c.call('post', '/auth/verify-otp').send({ challengeId: again, code: await c.lastCode(email) }).expect(200);
  await c.call('post', '/auth/login').send({ email, password: 'Attacker-Passw0rd' }).expect(401);
  await c.call('post', '/auth/login').send({ email, password: 'Victim-Passw0rd' }).expect(200);
});

it('keeps warehouse-scoped managers away from other warehouses’ members', async () => {
  const role = (await post('/roles', { name: 'Site lead', permissions: ['employee.read', 'employee.update', 'employee.invite', 'warehouse.read'] }).expect(201)).body.data;
  const roles = await c.roles(owner, org);
  roles['Site lead'] = role.id;
  const lead = await c.addMember(owner, org, 'Site lead', { warehouseIds: [a] });
  const basic = (await post('/roles', { name: 'Reader', permissions: ['warehouse.read'] }).expect(201)).body.data;
  const other = await c.addMember(owner, org, 'Reader', { warehouseIds: [b] });
  await c.call('patch', `/members/${other.membershipId}`, lead, org).send({ status: 'REMOVED' }).expect(403);
  await c.call('patch', `/members/${other.membershipId}`, lead, org).send({ warehouseIds: [a] }).expect(403);
  const invitation = (await post('/invitations', { email: 'b-side@example.com', roleId: basic.id, warehouseIds: [b] }).expect(201)).body.data;
  await c.call('post', `/invitations/${invitation.id}/cancel`, lead, org).expect(403);
});

it('stops serving an export once the requester loses a warehouse in it', async () => {
  await post('/roles', { name: 'Exporter', permissions: ['report.view', 'report.export', 'warehouse.read'] }).expect(201);
  const manager = await c.addMember(owner, org, 'Exporter', { warehouseIds: [a, b] });
  const e = (await post('/reports/inventory/exports', { format: 'xlsx' }, manager).expect(201)).body.data;
  await c.jobs.drain();
  const read = async () => (await c.call('get', `/reports/exports/${e.id}`, manager, org).expect(200)).body.data;
  const ready = await read();
  expect(ready.downloadUrl).toBeTruthy();
  const stored = await c.db.reportExport.findUniqueOrThrow({ where: { id: e.id } });
  await c.call('patch', `/members/${manager.membershipId}`, owner, org).send({ warehouseIds: [a] }).expect(200);
  expect((await read()).downloadUrl).toBeNull();
  await c.call('get', `/files/${stored.fileId}/url`, manager, org).expect(404);
});

it('applies the same archive rules to editing as to deleting', async () => {
  const patch = async (status: string) => {
    const current = await c.db.product.findUniqueOrThrow({ where: { id: product } });
    return c.call('patch', `/products/${product}`, owner, org).send({ status, version: current.version });
  };
  expect((await patch('ARCHIVED')).body.error.code).toBe('PRODUCT_HAS_STOCK');
  await c.db.organization.update({ where: { id: org }, data: { settings: { preventSelfApproval: false } } });
  const t = (await post('/transfers', { sourceWarehouseId: b, destinationWarehouseId: a, lines: [{ productId: product, quantity: 5 }] }).expect(201)).body.data;
  await post(`/transfers/${t.id}/approve`).expect(200);
  await post(`/transfers/${t.id}/dispatch`).expect(201);
  await c.call('delete', `/products/${product}`, owner, org).expect(409);
  expect((await patch('ARCHIVED')).body.error.code).toBe('PRODUCT_IN_USE');
});

it('does not activate a payment that was refunded before its success callback arrived', async () => {
  const realFetch = global.fetch;
  global.fetch = (async (url: any, init: any) =>
    String(url).startsWith('https://accept.paymob.com/')
      ? new Response(JSON.stringify({ client_secret: 'cs', intention_order_id: 777001 }), { status: 201 })
      : realFetch(url, init)) as typeof fetch;
  try {
    await post('/subscriptions/checkout', { planCode: 'BUSINESS', interval: 'MONTHLY', phone: '+201000000000' }).expect(201);
  } finally {
    global.fetch = realFetch;
  }
  const obj = {
    amount_cents: 149900, created_at: 'x', currency: 'EGP', error_occured: false, has_parent_transaction: false, id: 555001, integration_id: 111,
    is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
    order: { id: 777001 }, owner: 1, pending: false, source_data: { pan: '1', sub_type: 'Visa', type: 'card' }, success: true,
  };
  const send = (o: typeof obj) => {
    const fields = ['amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction', 'id', 'integration_id', 'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded', 'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending', 'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success'];
    const hmac = createHmac('sha512', 'test-hmac-secret').update(fields.map((f) => String(f.split('.').reduce((x: any, k) => x?.[k], o) ?? '')).join('')).digest('hex');
    return c.call('post', `/billing/webhooks/paymob?hmac=${hmac}`).send({ type: 'TRANSACTION', obj: o }).expect(200);
  };
  await send({ ...obj, is_refunded: true });
  await send(obj);
  const sub = await c.db.subscription.findUniqueOrThrow({ where: { organizationId: org }, include: { plan: true } });
  expect([sub.plan.code, sub.status]).toEqual(['PRO', 'TRIALING']);
});
