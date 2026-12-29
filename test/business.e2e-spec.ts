import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { client, Client, createTestApp, Session } from './helpers';

let app: NestExpressApplication;
let c: Client;
let owner: Session;
let org: string;
let rival: Session;
let rivalOrg: string;
let main: string;
let second: string;
let widget: string;
let supplier: string;

const key = () => ({ 'Idempotency-Key': randomUUID() });
const post = (url: string, body: object = {}, s: Session = owner, o: string = org) => c.call('post', url, s, o).set(key()).send(body);
const get = (url: string, s: Session = owner, o: string = org) => c.call('get', url, s, o);

const balance = async (warehouseId: string, productId = widget) => {
  const b = await c.db.inventoryBalance.findUnique({ where: { warehouseId_productId: { warehouseId, productId } } });
  return { onHand: Number(b?.onHand ?? 0), reserved: Number(b?.reserved ?? 0) };
};
/** The ledger and the balances must always agree. */
const expectLedgerConsistent = async () => {
  const res = await get('/inventory/reconciliation').expect(200);
  const rows = res.body.data.mismatches;
  expect(rows).toEqual([]);
};

beforeAll(async () => {
  app = await createTestApp();
  c = client(app);
  owner = await c.signUp('biz');
  org = await c.createOrg(owner, 'Business Org');
  rival = await c.signUp('rival');
  rivalOrg = await c.createOrg(rival, 'Rival Org');
  main = (await post('/warehouses', { name: 'Main', code: 'MAIN' }).expect(201)).body.data.id;
  second = (await post('/warehouses', { name: 'Second', code: 'SEC' }).expect(201)).body.data.id;
  widget = (await post('/products', { name: 'Widget', sku: 'W-1', barcode: '6221000000011', minStock: 5, openingStock: { warehouseId: main, quantity: 100 } }).expect(201)).body.data.id;
  supplier = (await post('/suppliers', { name: 'Acme Supplies' }).expect(201)).body.data.id;
});

afterAll(() => app.close());

describe('tenant isolation of business records', () => {
  it('another organization cannot read, change or reference them', async () => {
    for (const url of [`/products/${widget}`, `/warehouses/${main}`, `/suppliers/${supplier}`]) {
      await get(url, rival, rivalOrg).expect(404);
    }
    await c.call('patch', `/products/${widget}`, rival, rivalOrg).send({ name: 'hacked', version: 1 }).expect(404);
    expect((await get('/products', rival, rivalOrg).expect(200)).body.data).toEqual([]);
    expect((await get('/products?search=Widget', rival, rivalOrg).expect(200)).body.meta.total).toBe(0);
    await get('/products/barcode?code=6221000000011', rival, rivalOrg).expect(404);
    await get(`/reports/inventory?warehouseId=${main}`, rival, rivalOrg).expect(200).expect((r) => expect(r.body.data.rows).toEqual([]));
    const res = await post('/inventory/stock-out', { warehouseId: main, reason: 'theft', lines: [{ productId: widget, quantity: 1 }] }, rival, rivalOrg);
    expect([404, 422]).toContain(res.status);
    // Being a member of your own organization does not let you name a foreign one.
    await get(`/products/${widget}`, rival, org).expect(404);
    expect((await balance(main)).onHand).toBe(100);
  });

  it('SKU is unique inside one organization only', async () => {
    await post('/products', { name: 'Dup', sku: 'W-1' }).expect(409);
    await post('/products', { name: 'Theirs', sku: 'W-1' }, rival, rivalOrg).expect(201);
  });
});

describe('stock movements', () => {
  it('requires an idempotency key and applies a retried request once', async () => {
    await c.call('post', '/inventory/stock-in', owner, org).send({ warehouseId: main, lines: [{ productId: widget, quantity: 1 }] }).expect(400);
    const k = key();
    const body = { warehouseId: main, lines: [{ productId: widget, quantity: 10, unitCost: 2 }] };
    const first = await c.call('post', '/inventory/stock-in', owner, org).set(k).send(body).expect(201);
    const retry = await c.call('post', '/inventory/stock-in', owner, org).set(k).send(body).expect(201);
    expect(retry.body.data.id).toBe(first.body.data.id);
    await c.call('post', '/inventory/stock-in', owner, org).set(k).send({ ...body, warehouseId: second }).expect(409);
    expect((await balance(main)).onHand).toBe(110);
  });

  it('rejects insufficient stock and never lets concurrent requests spend the same units', async () => {
    await post('/inventory/stock-out', { warehouseId: main, reason: 'sale', lines: [{ productId: widget, quantity: 1000 }] }).expect(409);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => post('/inventory/stock-out', { warehouseId: main, reason: 'sale', lines: [{ productId: widget, quantity: 25 }] })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(4); // 110 / 25
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect((await balance(main)).onHand).toBe(10);
    await expectLedgerConsistent();
  });

  it('keeps the ledger immutable and corrects by reversal', async () => {
    const tx = (await post('/inventory/stock-in', { warehouseId: main, lines: [{ productId: widget, quantity: 90 }] }).expect(201)).body.data;
    await expect(c.db.inventoryTransaction.update({ where: { id: tx.id }, data: { notes: 'edited' } })).rejects.toThrow();
    await expect(c.db.inventoryTransactionLine.deleteMany({ where: { transactionId: tx.id } })).rejects.toThrow();
    await post(`/transactions/${tx.id}/reverse`, { reason: 'entered twice' }).expect(201);
    await post(`/transactions/${tx.id}/reverse`, { reason: 'again' }).expect(409);
    expect((await balance(main)).onHand).toBe(10);
    await expectLedgerConsistent();
  });
});

describe('transfers', () => {
  it('reserves, dispatches, receives partially and blocks over-receipt', async () => {
    await post('/inventory/stock-in', { warehouseId: main, lines: [{ productId: widget, quantity: 40 }] }).expect(201);
    const t = (await post('/transfers', { sourceWarehouseId: main, destinationWarehouseId: second, lines: [{ productId: widget, quantity: 30 }] }).expect(201)).body.data;
    if (t.status === 'PENDING_APPROVAL') await post(`/transfers/${t.id}/approve`).expect(200);
    expect(await balance(main)).toEqual({ onHand: 50, reserved: 30 });
    // Reserved units cannot be consumed by anyone else.
    await post('/inventory/stock-out', { warehouseId: main, reason: 'sale', lines: [{ productId: widget, quantity: 21 }] }).expect(409);
    await post(`/transfers/${t.id}/dispatch`).expect(201);
    expect(await balance(main)).toEqual({ onHand: 20, reserved: 0 });
    expect((await balance(second)).onHand).toBe(0);
    await post(`/transfers/${t.id}/receive`, { lines: [{ productId: widget, quantity: 31 }] }).expect(409);
    const part = await post(`/transfers/${t.id}/receive`, { lines: [{ productId: widget, quantity: 12 }] }).expect(201);
    expect(part.body.data.status).toBe('PARTIALLY_RECEIVED');
    const full = await post(`/transfers/${t.id}/receive`, { lines: [{ productId: widget, quantity: 18 }] }).expect(201);
    expect(full.body.data.status).toBe('RECEIVED');
    expect((await balance(second)).onHand).toBe(30);
    await expectLedgerConsistent();
  });
});

describe('adjustments, counts and warehouse scope', () => {
  it('limits scoped staff to their warehouses and applies counts only after approval', async () => {
    const worker = await c.addMember(owner, org, 'warehouse_employee', { warehouseIds: [second] });
    await get(`/warehouses/${second}`, worker).expect(200);
    expect([403, 404]).toContain((await get(`/warehouses/${main}`, worker)).status);
    expect([403, 404]).toContain((await post('/inventory/stock-out', { warehouseId: main, reason: 'sale', lines: [{ productId: widget, quantity: 1 }] }, worker)).status);
    await post('/inventory/stock-out', { warehouseId: second, reason: 'sale', lines: [{ productId: widget, quantity: 1 }] }, worker).expect(201);
    await post('/adjustments', { warehouseId: second, productId: widget, quantity: 1, reason: 'found' }, worker).expect(403);

    const count = (await post('/counts', { warehouseId: second, assigneeMembershipIds: [worker.membershipId] }).expect(201)).body.data;
    await post(`/counts/${count.id}/start`, {}, worker).expect(200);
    const view = (await get(`/counts/${count.id}`, worker).expect(200)).body.data;
    expect(view.lines[0].expectedQuantity).toBeUndefined(); // blind count
    await c.call('patch', `/counts/${count.id}/lines`, worker, org).send({ lines: [{ lineId: view.lines[0].lineId, countedQuantity: 25 }], submit: true }).expect(200);
    expect((await balance(second)).onHand).toBe(29);
    await post(`/counts/${count.id}/approve`, {}, worker).expect(403);
    await post(`/counts/${count.id}/approve`).expect(201);
    expect((await balance(second)).onHand).toBe(25);
    await post(`/counts/${count.id}/approve`).expect(409);
    await expectLedgerConsistent();
  });

  it('posts an adjustment once, after approval by someone else', async () => {
    const manager = await c.addMember(owner, org, 'inventory_manager');
    const a = (await post('/adjustments', { warehouseId: second, productId: widget, quantity: -5, reason: 'damaged' }, manager).expect(201)).body.data;
    if (a.status === 'PENDING') {
      await post(`/adjustments/${a.id}/approve`, {}, manager).expect(403);
      const both = await Promise.all([post(`/adjustments/${a.id}/approve`), post(`/adjustments/${a.id}/approve`)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    }
    expect((await balance(second)).onHand).toBe(20);
    await expectLedgerConsistent();
  });
});

describe('purchasing', () => {
  it('computes totals on the server, receives partially and refuses over-receipt', async () => {
    const line = { productId: widget, quantity: 10, unitPrice: 100, discountPercent: 10, taxPercent: 14 };
    await post('/purchase-orders', { supplierId: supplier, warehouseId: main, lines: [line], total: 1 }).expect(422);
    const po = (await post('/purchase-orders', { supplierId: supplier, warehouseId: main, lines: [line], submit: true }).expect(201)).body.data;
    expect(Number(po.total)).toBe(1026);
    await post(`/purchase-orders/${po.id}/receive`, { lines: [{ lineId: po.lines[0].id ?? po.lines[0].lineId, quantity: 1 }] }).expect(409);
    await post(`/purchase-orders/${po.id}/approve`).expect(200);
    const lineId = po.lines[0].id ?? po.lines[0].lineId;
    const before = (await balance(main)).onHand;
    await post(`/purchase-orders/${po.id}/receive`, { lines: [{ lineId, quantity: 11 }] }).expect(409);
    await post(`/purchase-orders/${po.id}/receive`, { lines: [{ lineId, quantity: 4 }] }).expect(201);
    expect((await get(`/purchase-orders/${po.id}`).expect(200)).body.data.status).toBe('PARTIALLY_RECEIVED');
    const race = await Promise.all([1, 2].map(() => post(`/purchase-orders/${po.id}/receive`, { lines: [{ lineId, quantity: 6 }] })));
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await balance(main)).onHand).toBe(before + 10);
    await get(`/purchase-orders/${po.id}`, rival, rivalOrg).expect(404);
    await expectLedgerConsistent();
  });
});

describe('reports, exports, dashboard and notifications', () => {
  it('views reports and produces downloadable Excel and PDF files', async () => {
    for (const type of ['inventory', 'movements', 'warehouses', 'purchases', 'suppliers', 'low-stock', 'transactions']) {
      await get(`/reports/${type}`).expect(200);
    }
    for (const format of ['xlsx', 'pdf']) {
      const e = (await post('/reports/inventory/exports', { format }).expect(201)).body.data;
      await c.jobs.drain();
      const done = (await get(`/reports/exports/${e.id}`).expect(200)).body.data;
      expect(done.status).toBe('READY');
      const url = new URL(done.downloadUrl);
      const file = await c.call('get', (url.pathname + url.search).replace('/api/v1', '')).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
      expect((file.body as Buffer).subarray(0, 2).toString()).toBe(format === 'xlsx' ? 'PK' : '%P');
      await get(`/reports/exports/${e.id}`, rival, rivalOrg).expect(404);
    }
    await get('/dashboard').expect(200);
    await get('/inventory').expect(200);
    await get('/inventory/pending-approvals').expect(200);
    await c.jobs.drain();
    expect((await get('/notifications').expect(200)).body.meta.total).toBeGreaterThan(0);
    await get('/notifications/unread-count').expect(200);
    await get('/notifications/preferences').expect(200);
  });
});

describe('files', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const upload = (s: Session, o: string, name: string, data: Buffer) =>
    c.call('post', '/files', s, o).field('purpose', 'PRODUCT_IMAGE').field('entityId', widget).attach('file', data, name);
  const path = (u: string) => {
    const url = new URL(u);
    return (url.pathname + url.search).replace('/api/v1', '');
  };

  it('validates content, isolates tenants and expires links', async () => {
    await upload(owner, org, 'evil.png', Buffer.from('<?php echo 1;')).expect(422);
    await upload(owner, org, 'photo.exe', png).expect(422);
    await upload(owner, org, 'big.png', Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)])).expect(413);
    await upload(rival, rivalOrg, 'x.png', png).expect(404);
    const f = (await upload(owner, org, 'photo.png', png).expect(201)).body.data;
    await get(`/files/${f.id}/url`, rival, rivalOrg).expect(404);
    await c.call('get', path(f.url)).expect(200);
    await c.call('get', path(f.url).replace(/sig=.{8}/, 'sig=00000000')).expect(403);
    await c.call('get', path(f.url).replace(/exp=\d+/, 'exp=1')).expect(403);
  });
});

describe('profile picture and filters', () => {
  it('stores an avatar behind an expiring link', async () => {
    await c.call('post', '/me/avatar', owner).attach('file', Buffer.from('not an image'), 'a.png').expect(422);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    const url = new URL((await c.call('post', '/me/avatar', owner).attach('file', png, 'me.png').expect(201)).body.data.avatarUrl);
    await c.call('get', (url.pathname + url.search).replace('/api/v1', '')).expect(200);
    await c.call('get', url.pathname.replace('/api/v1', '') + '?exp=1&sig=x').expect(403);
    expect((await c.call('get', '/me', owner).expect(200)).body.data.avatarUrl).toBeTruthy();
  });

  it('accepts the list filters', async () => {
    const today = new Date().toISOString().slice(0, 10);
    expect((await get(`/transactions?from=${today}&to=${today}`).expect(200)).body.meta.total).toBeGreaterThan(0);
    await get(`/members?warehouseId=${second}`).expect(200);
    await get(`/inventory/pending-approvals?type=ADJUSTMENT&warehouseId=${second}&limit=5`).expect(200);
    await get(`/suppliers/${supplier}?from=2020-01-01&to=${today}`).expect(200);
    await get(`/subscriptions/invoices?from=${today}&to=${today}`).expect(200);
  });
});

describe('minimum stock per warehouse', () => {
  it('judges every warehouse by its own threshold', async () => {
    const id = (await post('/products', { name: 'Bolt', sku: 'BOLT', minStock: 5, openingStock: { warehouseId: main, quantity: 100 } }).expect(201)).body.data.id;
    await post('/inventory/stock-in', { warehouseId: second, lines: [{ productId: id, quantity: 30 }] }).expect(201);
    const set = (warehouseId: string, minStock: number | null) => c.call('put', `/products/${id}/warehouses/${warehouseId}/min-stock`, owner, org).send({ minStock });
    await set(second, 20).expect(200);
    await set(second, -1).expect(422);
    await c.call('put', `/products/${id}/warehouses/${second}/min-stock`, rival, rivalOrg).send({ minStock: 1 }).expect(404);
    const low = async () => (await get(`/reports/low-stock?productId=${id}`).expect(200)).body.data.rows;
    expect(await low()).toEqual([]);

    await post('/inventory/stock-out', { warehouseId: second, reason: 'sale', lines: [{ productId: id, quantity: 15 }] }).expect(201);
    // 115 in total, but the second warehouse is below its own 20.
    const rows = await low();
    expect(rows).toHaveLength(1);
    expect([rows[0].warehouse, Number(rows[0].minStock), Number(rows[0].available), Number(rows[0].shortage)]).toEqual(['Second', 20, 15, 5]);
    const product = (await get(`/products/${id}`).expect(200)).body.data;
    expect(product.stockStatus).toBe('LOW_STOCK');
    expect(product.warehouses.find((w: any) => w.warehouseId === second)).toMatchObject({ stockStatus: 'LOW_STOCK', customMinStock: true });
    expect(product.warehouses.find((w: any) => w.warehouseId === main)).toMatchObject({ stockStatus: 'IN_STOCK', customMinStock: false });
    expect((await get(`/inventory?warehouseId=${second}&status=LOW_STOCK`).expect(200)).body.data.map((r: any) => r.sku)).toContain('BOLT');
    await c.jobs.drain();
    expect(await c.db.notification.count({ where: { organizationId: org, type: 'LOW_STOCK', body: { contains: 'in Second' } } })).toBeGreaterThan(0);

    await set(second, null).expect(200);
    expect(await low()).toEqual([]); // back to the default of 5
  });
});

describe('route protection', () => {
  it('denies anonymous callers on every documented non-public route', async () => {
    const { openApiDocument } = await import('../src/setup');
    const doc = openApiDocument(app);
    const open: string[] = [];
    for (const [route, operations] of Object.entries(doc.paths)) {
      for (const method of Object.keys(operations) as ('get' | 'post' | 'patch' | 'put' | 'delete')[]) {
        const url = route.replace('/api/v1', '').replace(/\{[^}]+\}/g, randomUUID());
        const res = await c.call(method, url).send({});
        if (res.status !== 401) open.push(`${method.toUpperCase()} ${route.replace('/api/v1', '')}`);
      }
    }
    // Reviewed list: anything new that answers without a token must be added here on purpose.
    expect(open.filter((r) => !/^(GET|POST) \/(auth\/|health|invitations\/(preview|accept)|files\/download|avatars|billing\/webhooks)/.test(r))).toEqual([]);
  });
});
