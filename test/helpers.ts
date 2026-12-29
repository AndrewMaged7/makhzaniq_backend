import { appendFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { MailService } from '../src/integrations/mail.service';
import { JobsService } from '../src/jobs/jobs.service';
import { configureApp } from '../src/setup';

export const PASSWORD = 'Str0ngPassword!';
let seq = 0;

export async function createTestApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ['error'] });
  if (process.env.RECORD_API) recordExamples(app, process.env.RECORD_API);
  configureApp(app);
  await app.init();
  return app;
}

/** Captures real request/response pairs for docs/API.md (see scripts/generate-api-docs.ts). */
function recordExamples(app: NestExpressApplication, file: string) {
  app.use((req: any, res: any, next: () => void) => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      if (req.route?.path) {
        appendFileSync(file, JSON.stringify({ method: req.method, path: req.route.path, status: res.statusCode, query: req.query, request: req.body, response: body }) + '\n');
      }
      return json(body);
    };
    next();
  });
}

export interface Session {
  token: string;
  refreshToken: string;
  userId: string;
  email: string;
}

export function client(app: NestExpressApplication) {
  const jobs = app.get(JobsService);
  const mail = app.get(MailService);
  const db = app.get(PrismaService);

  const call = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string, s?: { token: string }, org?: string) => {
    const n = ++seq;
    const r = request(app.getHttpServer())[method](`/api/v1${url}`).set('X-Forwarded-For', `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`);
    if (s) r.set('Authorization', `Bearer ${s.token}`);
    if (org) r.set('X-Organization-Id', org);
    return r;
  };

  const lastMail = async (to: string) => {
    await jobs.drain();
    const found = [...mail.outbox].reverse().find((m) => m.to === to);
    if (!found) throw new Error(`No mail for ${to}`);
    return found;
  };
  const lastCode = async (to: string) => /code is (\d{6})/.exec((await lastMail(to)).text)![1];

  const signUp = async (label = 'user'): Promise<Session> => {
    const email = `${label.toLowerCase().replace(/\W+/g, '-')}-${++seq}-${Date.now()}@example.com`;
    const reg = await call('post', '/auth/register').send({ name: label, email, password: PASSWORD, acceptTerms: true, termsVersion: '1' }).expect(201);
    const res = await call('post', '/auth/verify-otp').send({ challengeId: reg.body.data.challengeId, code: await lastCode(email) }).expect(200);
    return { token: res.body.data.accessToken, refreshToken: res.body.data.refreshToken, userId: res.body.data.user.id, email };
  };

  const createOrg = async (s: Session, name = 'Org'): Promise<string> =>
    (await call('post', '/organizations', s).send({ name, deviceId: `device-${s.userId}`, platform: 'android' }).expect(201)).body.data.organizationId;

  const roles = async (s: Session, org: string): Promise<Record<string, string>> => {
    const res = await call('get', '/roles', s, org).expect(200);
    return Object.fromEntries(res.body.data.map((r: any) => [r.key ?? r.name, r.id]));
  };

  /** Invites and accepts, returning the new member's session and membership id. */
  const addMember = async (owner: Session, org: string, roleKey: string, extra: object = {}) => {
    const member = await signUp(roleKey);
    const roleId = (await roles(owner, org))[roleKey];
    await call('post', '/invitations', owner, org).send({ email: member.email, roleId, ...extra }).expect(201);
    const token = /token=([\w-]+)/.exec((await lastMail(member.email)).text)![1];
    const res = await call('post', '/invitations/accept', member).send({ token }).expect(200);
    return { ...member, membershipId: res.body.data.membershipId as string };
  };

  return { call, lastMail, lastCode, signUp, createOrg, roles, addMember, db, jobs, mail };
}

export type Client = ReturnType<typeof client>;
