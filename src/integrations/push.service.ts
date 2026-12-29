import { Injectable } from '@nestjs/common';
import { createSign } from 'node:crypto';
import { env } from '../config/env';

export interface PushMessage {
  token: string;
  title: string;
  body: string;
  data: Record<string, string>;
}

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** Firebase Cloud Messaging (HTTP v1). Disabled until a service account is configured. */
@Injectable()
export class PushService {
  private access?: { token: string; expiresAt: number };

  get enabled() {
    return !!env.fcm;
  }

  /** `gone` means the token is dead and should be forgotten; other failures throw so the job retries. */
  async send(m: PushMessage): Promise<'sent' | 'gone'> {
    const account = env.fcm!;
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.projectId}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: m.token,
          notification: { title: m.title, body: m.body },
          data: m.data,
          android: { priority: 'high' },
          apns: { payload: { aps: { sound: 'default' } } },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return 'sent';
    const error: any = await res.json().catch(() => null);
    if (res.status === 404 || error?.error?.details?.some((d: any) => d.errorCode === 'UNREGISTERED')) return 'gone';
    if (res.status === 401) this.access = undefined;
    throw new Error(`FCM ${res.status}`);
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt > Date.now()) return this.access.token;
    const { clientEmail, privateKey } = env.fcm!;
    const now = Math.floor(Date.now() / 1000);
    const url = 'https://oauth2.googleapis.com/token';
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: url, iat: now, exp: now + 3600 })}`;
    const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url')}`;
    const res = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google sign-in ${res.status}`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.access = { token: json.access_token, expiresAt: Date.now() + (json.expires_in - 60) * 1000 };
    return this.access.token;
  }
}
