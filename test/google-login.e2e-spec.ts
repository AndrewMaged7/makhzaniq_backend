import { generateKeyPairSync } from 'node:crypto';

process.env.GOOGLE_CLIENT_IDS = 'web-client.apps.googleusercontent.com';

import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { client, Client, createTestApp } from './helpers';

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'jwk' } as any });
const google = pair();
const attacker = pair();
const realFetch = global.fetch;
let app: NestExpressApplication;
let c: Client;

beforeAll(async () => {
  global.fetch = (async (url: any, init: any) =>
    String(url) === 'https://www.googleapis.com/oauth2/v3/certs'
      ? new Response(JSON.stringify({ keys: [{ ...(google.publicKey as any), kid: 'k1' }] }))
      : realFetch(url, init)) as typeof fetch;
  app = await createTestApp();
  c = client(app);
});

afterAll(async () => {
  global.fetch = realFetch;
  await app.close();
});

const token = (claims: object, key = google.privateKey, opts: object = {}) =>
  new JwtService({}).sign(
    { sub: 'g-1', email: 'Sara.Google@gmail.com', email_verified: true, name: 'Sara', ...claims },
    { secret: key as any, algorithm: 'RS256', keyid: 'k1', expiresIn: '5m', issuer: 'https://accounts.google.com', audience: 'web-client.apps.googleusercontent.com', ...opts },
  );
const signIn = (idToken: string, extra: object = { acceptTerms: true, termsVersion: '1.0' }) => c.call('post', '/auth/google').send({ idToken, ...extra });

describe('Google sign-in', () => {
  it('rejects forged, expired and foreign tokens', async () => {
    await signIn(token({}, attacker.privateKey)).expect(401);
    await signIn(token({}, google.privateKey, { audience: 'someone-else' })).expect(401);
    await signIn(token({}, google.privateKey, { issuer: 'https://evil.example' })).expect(401);
    await signIn(token({}, google.privateKey, { expiresIn: -10 })).expect(401);
    await signIn(token({ email_verified: false })).expect(401);
    await signIn('not-a-token').expect(401);
  });

  it('asks for the terms, then creates the account once', async () => {
    const res = await signIn(token({}), {}).expect(422);
    expect(res.body.error.code).toBe('TERMS_REQUIRED');
    const first = (await signIn(token({})).expect(200)).body.data;
    expect([first.user.email, first.user.verified]).toEqual(['sara.google@gmail.com', true]);
    const again = (await signIn(token({}), {}).expect(200)).body.data;
    expect(again.user.id).toBe(first.user.id);
    await c.call('get', '/me', { token: first.accessToken }).expect(200);
  });

  it('links an existing account by email, but not a second Google account', async () => {
    const u = await c.signUp('linked');
    const row = await c.db.user.findUniqueOrThrow({ where: { id: u.userId } });
    await c.db.user.update({ where: { id: u.userId }, data: { email: 'linked.person@gmail.com' } });
    const res = await signIn(token({ sub: 'g-2', email: 'linked.person@gmail.com' }), {}).expect(200);
    expect(res.body.data.user.id).toBe(u.userId);
    expect((await c.db.user.findUniqueOrThrow({ where: { id: u.userId } })).passwordHash).toBe(row.passwordHash);
    await signIn(token({ sub: 'g-3', email: 'linked.person@gmail.com' }), {}).expect(403);
  });

  it('removes a password planted on a never-verified account', async () => {
    await c.db.user.create({ data: { email: 'victim@gmail.com', name: 'X', passwordHash: 'planted' } });
    await signIn(token({ sub: 'g-4', email: 'victim@gmail.com' })).expect(200);
    const user = await c.db.user.findUniqueOrThrow({ where: { email: 'victim@gmail.com' } });
    expect([user.status, user.passwordHash === 'planted']).toEqual(['ACTIVE', false]);
  });

  it('refuses mailboxes Google does not own, platform admins and suspended accounts', async () => {
    await signIn(token({ sub: 'g-5', email: 'someone@company.example' })).expect(403);
    await c.db.user.update({ where: { email: 'victim@gmail.com' }, data: { isPlatformAdmin: true } });
    await signIn(token({ sub: 'g-4', email: 'victim@gmail.com' })).expect(403);
    await c.db.user.update({ where: { email: 'victim@gmail.com' }, data: { isPlatformAdmin: false, status: 'SUSPENDED' } });
    await signIn(token({ sub: 'g-4', email: 'victim@gmail.com' })).expect(403);
  });
});
