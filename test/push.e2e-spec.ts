import { generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'wms-test', client_email: 'push@wms-test.iam.gserviceaccount.com', private_key: privateKey });

import { NestExpressApplication } from '@nestjs/platform-express';
import { client, Client, createTestApp, Session } from './helpers';

let app: NestExpressApplication;
let c: Client;
let owner: Session;
let org: string;
const realFetch = global.fetch;
const pushed: any[] = [];
let gone = false;

beforeAll(async () => {
  global.fetch = (async (url: any, init: any) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
    if (String(url).startsWith('https://fcm.googleapis.com/')) {
      if (gone) return new Response(JSON.stringify({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 });
      pushed.push(JSON.parse(init.body).message);
      return new Response('{}');
    }
    return realFetch(url, init);
  }) as typeof fetch;
  app = await createTestApp();
  c = client(app);
  owner = await c.signUp('pushed');
  org = await c.createOrg(owner, 'Push Org');
});

afterAll(async () => {
  global.fetch = realFetch;
  await app.close();
});

const TOKEN = 'fcm-token-0123456789-abcdefghij';
const register = () => c.call('put', '/devices/push-token', owner).send({ token: TOKEN, platform: 'android' });
const notify = async (key: string) => {
  const { NotificationsDispatcher } = await import('../src/modules/notifications/notifications.service');
  await app.get(NotificationsDispatcher).emit({ organizationId: org, type: 'SECURITY', title: 'Hello', body: 'World', eventKey: key, userIds: [owner.userId] });
  // notify, then the push jobs it created
  await c.jobs.drain();
};

describe('push notifications', () => {
  it('needs a signed-in user', async () => {
    await c.call('put', '/devices/push-token').send({ token: TOKEN, platform: 'android' }).expect(401);
  });

  it('sends to the registered phone once', async () => {
    await register().expect(200);
    await register().expect(200);
    expect(await c.db.deviceToken.count()).toBe(1);
    await notify('push-1');
    await notify('push-1');
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ token: TOKEN, notification: { title: 'Hello', body: 'World' }, data: { organizationId: org, type: 'SECURITY' } });
  });

  it('stops after the token is removed', async () => {
    await c.call('delete', '/devices/push-token', owner).expect(200);
    await notify('push-2');
    expect(pushed).toHaveLength(1);
  });

  it('forgets a dead token', async () => {
    await register().expect(200);
    gone = true;
    await notify('push-3');
    expect(await c.db.deviceToken.count()).toBe(0);
    gone = false;
  });

  it('stops after logout', async () => {
    await register().expect(200);
    await c.db.session.updateMany({ where: { userId: owner.userId }, data: { revokedAt: new Date() } });
    await notify('push-4');
    expect(pushed).toHaveLength(1);
  });
});
