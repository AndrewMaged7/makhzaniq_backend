import { NestExpressApplication } from '@nestjs/platform-express';
import { Client, client, createTestApp, PASSWORD } from './helpers';

describe('Authentication', () => {
  let app: NestExpressApplication;
  let c: Client;
  beforeAll(async () => {
    app = await createTestApp();
    c = client(app);
  });
  afterAll(() => app.close());

  const register = (email: string, password = PASSWORD) =>
    c.call('post', '/auth/register').send({ name: 'Test', email, password, acceptTerms: true, termsVersion: '1' });

  it('registers, rejects a wrong code, verifies once only', async () => {
    const email = 'reg@example.com';
    const { challengeId } = (await register(email).expect(201)).body.data;
    const code = await c.lastCode(email);
    await c.call('post', '/auth/login').send({ email, password: PASSWORD }).expect(403);
    await c.call('post', '/auth/verify-otp').send({ challengeId, code: code === '000000' ? '111111' : '000000' }).expect(422);
    const ok = await c.call('post', '/auth/verify-otp').send({ challengeId, code }).expect(200);
    expect(JSON.stringify(ok.body)).not.toMatch(/passwordHash|codeHash|argon2/);
    await c.call('post', '/auth/verify-otp').send({ challengeId, code }).expect(422);
  });

  it('locks a challenge after five wrong attempts', async () => {
    const email = 'brute@example.com';
    const { challengeId } = (await register(email).expect(201)).body.data;
    const code = await c.lastCode(email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await c.call('post', '/auth/verify-otp').send({ challengeId, code: wrong }).expect(422);
    await c.call('post', '/auth/verify-otp').send({ challengeId, code }).expect(422);
  });

  it('rejects an expired code', async () => {
    const email = 'expired@example.com';
    const { challengeId } = (await register(email).expect(201)).body.data;
    const code = await c.lastCode(email);
    await c.db.otpChallenge.update({ where: { id: challengeId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await c.call('post', '/auth/verify-otp').send({ challengeId, code }).expect(422);
  });

  it('does not reveal existing accounts or create duplicates', async () => {
    const s = await c.signUp();
    const again = await register(s.email.toUpperCase()).expect(201);
    expect(again.body.data.challengeId).toBeDefined();
    expect(await c.db.user.count({ where: { email: s.email } })).toBe(1);
    const unknown = await c.call('post', '/auth/forgot-password').send({ email: 'nobody@example.com' }).expect(200);
    const known = await c.call('post', '/auth/forgot-password').send({ email: s.email }).expect(200);
    expect(Object.keys(unknown.body.data).sort()).toEqual(Object.keys(known.body.data).sort());
  });

  it('rejects unknown fields such as isPlatformAdmin', async () => {
    const res = await register('mass@example.com').send({ isPlatformAdmin: true }).expect(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rate limits password guessing', async () => {
    const s = await c.signUp();
    const attempt = () => c.call('post', '/auth/login').set('X-Forwarded-For', '9.9.9.9').send({ email: s.email, password: 'wrong-pass-1' });
    for (let i = 0; i < 5; i++) await attempt().expect(401);
    await attempt().expect(429);
  });

  it('rotates refresh tokens and kills the session on reuse', async () => {
    const s = await c.signUp();
    const next = await c.call('post', '/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    await c.call('post', '/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
    await c.call('post', '/auth/refresh').send({ refreshToken: next.body.data.refreshToken }).expect(401);
    await c.call('get', '/me', s).expect(401);
  });

  it('invalidates sessions on logout and password reset', async () => {
    const s = await c.signUp();
    await c.call('post', '/auth/logout', s).expect(200);
    await c.call('get', '/me', s).expect(401);

    const login = await c.call('post', '/auth/login').send({ email: s.email, password: PASSWORD }).expect(200);
    const second = { token: login.body.data.accessToken };
    const { challengeId } = (await c.call('post', '/auth/forgot-password').send({ email: s.email }).expect(200)).body.data;
    const code = await c.lastCode(s.email);
    await c.call('post', '/auth/reset-password').send({ challengeId, code, newPassword: 'An0therPassword!' }).expect(200);
    await c.call('get', '/me', second).expect(401);
    await c.call('post', '/auth/login').send({ email: s.email, password: PASSWORD }).expect(401);
    await c.call('post', '/auth/login').send({ email: s.email, password: 'An0therPassword!' }).expect(200);
  });

  it('blocks a suspended account immediately', async () => {
    const s = await c.signUp();
    await c.db.user.update({ where: { id: s.userId }, data: { status: 'SUSPENDED' } });
    await c.call('get', '/me', s).expect(403);
  });

  it('rejects tampered tokens and missing tokens', async () => {
    const s = await c.signUp();
    await c.call('get', '/me').expect(401);
    await c.call('get', '/me', { token: s.token.slice(0, -3) + 'abc' }).expect(401);
  });

  it('keeps job payloads (codes) encrypted at rest', async () => {
    await register('enc@example.com').expect(201);
    const job = await c.db.job.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    expect(job.payload).not.toContain('enc@example.com');
  });
});
