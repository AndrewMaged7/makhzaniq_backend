import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import * as argon2 from 'argon2';
import { env } from '../config/env';

/** Independent sub-keys per use, derived from APP_SECRET. */
const key = (label: string) => Buffer.from(hkdfSync('sha256', env.appSecret, 'wms', label, 32));
const keys = { otp: key('otp'), enc: key('encryption'), url: key('signed-url'), device: key('device') };

export const randomToken = () => randomBytes(32).toString('base64url');
export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export const otpCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const otpHash = (challengeId: string, code: string) => createHmac('sha256', keys.otp).update(`${challengeId}:${code}`).digest('hex');
export const deviceHash = (platform: string, deviceId: string) => createHmac('sha256', keys.device).update(`${platform}:${deviceId}`).digest('hex');
export const signUrl = (data: string) => createHmac('sha256', keys.url).update(data).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keys.enc, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

export function decrypt(payload: string): string {
  const raw = Buffer.from(payload, 'base64');
  const d = createDecipheriv('aes-256-gcm', keys.enc, raw.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

export const hashPassword = (p: string) => argon2.hash(p, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (hash: string, p: string) => argon2.verify(hash, p).catch(() => false);
