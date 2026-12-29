/** Every remaining route once, so no endpoint ships without having been executed. */
import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { client, Client, createTestApp, PASSWORD, Session } from './helpers';

let app: NestExpressApplication;
let c: Client;
let owner: Session;
let org: string;
let main: string;
let spare: string;
let widget: string;
let supplier: string;

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const run = async (method: Method, url: string, body?: object, status = method === 'post' ? 201 : 200, s: Session = owner) => {
  const r = c.call(method, url, s, org).set('Idempotency-Key', randomUUID());
  const res = await (body ? r.send(body) : r);
  if (res.status !== status) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const reason = { reason: 'Entered by mistake' };
const local = (url: string) => { const u = new URL(url); return (u.pathname + u.search).replace('/api/v1', ''); };

beforeAll(async () => {
  app = await createTestApp();
  c = client(app);
  owner = await c.signUp('all');
  org = await c.createOrg(owner, 'Everything Org');
  main = (await run('post', '/warehouses', { name: 'Main', code: 'MAIN' })).id;
  spare = (await run('post', '/warehouses', { name: 'Spare', code: 'SPARE' })).id;
  widget = (await run('post', '/products', { name: 'Widget', sku: 'W-1', openingStock: { warehouseId: main, quantity: 100 } })).id;
  supplier = (await run('post', '/suppliers', { name: 'Acme' })).id;
});

afterAll(() => app.close());

it('account and authentication', async () => {
  const user = await c.signUp('profile');
  await run('patch', '/me', { name: 'New Name' }, 200, user);
  await run('put', '/me/preferences', { language: 'ar', theme: 'dark' }, 200, user);
  const avatar = await c.call('post', '/me/avatar', user).attach('file', PNG, 'me.png').expect(201);
  await c.call('get', local(avatar.body.data.avatarUrl)).expect(200);
  await run('delete', '/me/avatar', undefined, 200, user);
  await run('post', '/me/change-password', { currentPassword: PASSWORD, newPassword: 'An0therPassword!' }, 200, user);
  const newEmail = `changed-${Date.now()}@example.com`;
  const change = await run('post', '/me/email', { newEmail, password: 'An0therPassword!' }, 200, user);
  await run('post', '/me/email/confirm', { challengeId: change.challengeId, code: await c.lastCode(newEmail) }, 200, user);
  await run('post', '/auth/logout-all', undefined, 200, user);
  await c.call('get', '/me', user).expect(401);

  await c.db.user.update({ where: { email: newEmail }, data: { isPlatformAdmin: true } });
  const step = await c.call('post', '/auth/login').send({ email: newEmail, password: 'An0therPassword!' }).expect(200);
  expect(step.body.data.secondFactorRequired).toBe(true);
  await c.call('post', '/auth/admin/verify-otp').send({ challengeId: step.body.data.challengeId, code: await c.lastCode(newEmail) }).expect(200);
});

it('organization, roles, members and invitations', async () => {
  await run('patch', '/organizations/current', { businessType: 'Retail' });
  await run('get', '/organizations/current/settings');
  await run('patch', '/organizations/current/settings', { preventSelfApproval: true });
  await run('patch', '/organizations/current/setup', { step: 2 });
  await run('get', '/organizations/current/support-access');
  await run('get', '/roles/permissions');
  const role = await run('post', '/roles', { name: 'Clerk', permissions: ['product.read'] });
  await run('patch', `/roles/${role.id}`, { description: 'Reads products' });
  await run('delete', `/roles/${role.id}`);

  const viewer = (await c.roles(owner, org)).viewer;
  const invitee = await c.signUp('invitee');
  const inv = await run('post', '/invitations', { email: invitee.email, roleId: viewer });
  await run('get', '/invitations');
  await run('post', `/invitations/${inv.id}/resend`, undefined, 200);
  const token = /token=([\w-]+)/.exec((await c.lastMail(invitee.email)).text)![1];
  await c.call('post', '/invitations/preview').send({ token }).expect(200);

  const admin = await c.addMember(owner, org, 'admin');
  await run('get', `/members/${admin.membershipId}`);
  await run('post', '/organizations/current/transfer-ownership', { membershipId: admin.membershipId, password: PASSWORD }, 200);
  const mine = (await run('get', '/members')).find((m: any) => m.userId === owner.userId);
  await run('post', '/organizations/current/transfer-ownership', { membershipId: mine.membershipId, password: PASSWORD }, 200, admin);
});

it('warehouses, locations, categories, suppliers and products', async () => {
  await run('get', '/warehouses');
  const w = await run('get', `/warehouses/${spare}`);
  await run('patch', `/warehouses/${spare}`, { city: 'Cairo', version: w.version });
  const zone = await run('post', `/warehouses/${spare}/locations`, { type: 'ZONE', name: 'Zone A', code: 'A' });
  await run('get', `/warehouses/${spare}/locations`);
  await run('get', `/warehouses/${spare}/locations/${zone.id}`);
  await run('patch', `/warehouses/${spare}/locations/${zone.id}`, { name: 'Zone 1' });
  const bin = await run('post', `/warehouses/${main}/locations`, { type: 'BIN', name: 'Bin', code: 'B1' });
  await run('post', '/inventory/relocate', { warehouseId: main, productId: widget, quantity: 3, toLocationId: bin.id });

  const cat = await run('post', '/categories', { name: 'Tools' });
  await run('get', '/categories');
  await run('patch', `/categories/${cat.id}`, { name: 'Hand tools' });
  await run('delete', `/categories/${cat.id}`);

  await run('get', '/suppliers');
  await run('patch', `/suppliers/${supplier}`, { notes: 'Pays in 30 days' });

  const p = await run('get', `/products/${widget}`);
  await run('patch', `/products/${widget}`, { barcode: '6229999999999', version: p.version });
  await run('get', '/products/barcode?code=6229999999999');
  const temp = await run('post', '/products', { name: 'Temporary', sku: 'TMP' });
  await run('delete', `/products/${temp.id}`);
  await run('delete', `/warehouses/${spare}`);

  const upload = await c.call('post', '/files', owner, org).field('purpose', 'PRODUCT_IMAGE').field('entityId', widget).attach('file', PNG, 'w.png').expect(201);
  await run('get', `/files?purpose=PRODUCT_IMAGE&entityId=${widget}`);
  const link = await run('get', `/files/${upload.body.data.id}/url`);
  await c.call('get', local(link.url)).expect(200);
});

it('adjustments, transfers, counts and history', async () => {
  const clerk = await c.addMember(owner, org, 'inventory_manager');
  const adjust = () => run('post', '/adjustments', { warehouseId: main, productId: widget, quantity: -1, reason: 'Damaged' }, 201, clerk);
  await run('post', `/adjustments/${(await adjust()).id}/reject`, reason, 200);
  await run('post', `/adjustments/${(await adjust()).id}/cancel`, reason, 200, clerk);
  await run('get', '/adjustments');

  const other = (await run('post', '/warehouses', { name: 'Branch', code: 'BR' })).id;
  const transfer = () => run('post', '/transfers', { sourceWarehouseId: main, destinationWarehouseId: other, lines: [{ productId: widget, quantity: 5 }] }, 201, clerk);
  const t1 = await transfer();
  await run('get', '/transfers');
  await run('get', `/transfers/${t1.id}`);
  await run('post', `/transfers/${t1.id}/reject`, reason, 200);
  await run('post', `/transfers/${(await transfer()).id}/cancel`, reason, 200, clerk);
  const t3 = await transfer();
  await run('post', `/transfers/${t3.id}/approve`, undefined, 200);
  await run('post', `/transfers/${t3.id}/dispatch`);
  await run('post', `/transfers/${t3.id}/return-remaining`, reason);

  const count = async () => {
    const created = await run('post', '/counts', { warehouseId: main, productIds: [widget] });
    await run('post', `/counts/${created.id}/start`, undefined, 200);
    return created.id as string;
  };
  const k1 = await count();
  const lines = (await run('get', `/counts/${k1}`)).lines;
  await run('patch', `/counts/${k1}/lines`, { lines: [{ lineId: lines[0].lineId, countedQuantity: 1 }], submit: true });
  await run('post', `/counts/${k1}/reject`, reason, 200);
  await run('post', `/counts/${k1}/cancel`, undefined, 200);
  await run('get', '/counts');

  const tx = (await run('get', '/transactions'))[0];
  await run('get', `/transactions/${tx.id}`);
});

it('purchase order lifecycle', async () => {
  const body = { supplierId: supplier, warehouseId: main, lines: [{ productId: widget, quantity: 10, unitPrice: 5 }] };
  const draft = () => run('post', '/purchase-orders', body);
  const a = await draft();
  await run('get', '/purchase-orders');
  await run('patch', `/purchase-orders/${a.id}`, { ...body, notes: 'Urgent', version: a.version });
  await run('post', `/purchase-orders/${a.id}/submit`, undefined, 200);
  await run('post', `/purchase-orders/${a.id}/reject`, undefined, 200);
  await run('post', `/purchase-orders/${a.id}/cancel`, undefined, 200);
  const b = await draft();
  await run('post', `/purchase-orders/${b.id}/submit`, undefined, 200);
  const boss = await c.addMember(owner, org, 'admin');
  await run('post', `/purchase-orders/${b.id}/approve`, undefined, 200, boss);
  const po = (await run('get', `/purchase-orders/${b.id}`)).lines[0];
  const lineId = po.lineId ?? po.id;
  await run('post', `/purchase-orders/${b.id}/receive`, { lines: [{ lineId, quantity: 4 }] });
  await run('post', `/purchase-orders/${b.id}/return`, { lines: [{ lineId, quantity: 1 }], reason: 'Broken' });
  await run('post', `/purchase-orders/${b.id}/close`, undefined, 200);
});

it('notifications, reports and billing', async () => {
  await c.jobs.drain();
  const list = await run('get', '/notifications');
  await run('put', '/notifications/preferences', { type: 'LOW_STOCK', inApp: true, email: false });
  await run('get', `/notifications/${list[0].id}`);
  await run('post', `/notifications/${list[0].id}/read`, undefined, 200);
  await run('post', '/notifications/read-all', undefined, 200);
  await run('get', '/reports');
  await run('get', '/reports/exports');

  await run('get', '/subscriptions/plans');
  await run('post', '/subscriptions/cancel', undefined, 200);
  await run('post', '/subscriptions/resume', undefined, 200);
  const plan = await c.db.subscriptionPlan.findUniqueOrThrow({ where: { code: 'PRO' } });
  const invoice = await c.db.invoice.create({ data: { organizationId: org, planId: plan.id, interval: 'MONTHLY', amountMinor: plan.priceMonthly, currency: 'EGP', createdById: owner.userId, number: `INV-T-${Date.now()}` } });
  await run('get', `/subscriptions/invoices/${invoice.id}`);
  await c.call('get', `/subscriptions/invoices/${invoice.id}/pdf`, owner, org).expect(200).expect('Content-Type', /pdf/);
  const method = await c.db.paymentMethod.create({ data: { organizationId: org, tokenEncrypted: 'x', tokenHash: randomUUID(), maskedPan: '**** 4242', brand: 'VISA' } });
  await run('patch', `/subscriptions/payment-methods/${method.id}/default`);
  await run('delete', `/subscriptions/payment-methods/${method.id}`);
});

it('platform plan management', async () => {
  const admin = await c.signUp('root');
  await c.db.user.update({ where: { id: admin.userId }, data: { isPlatformAdmin: true } });
  const code = `T${Date.now()}`;
  const plan = await run('post', '/platform/plans', { code, name: 'Trial plan', priceMonthly: 100, priceYearly: 1000 }, 201, admin);
  await run('patch', `/platform/plans/${plan.id}`, { active: false }, 200, admin);
});
