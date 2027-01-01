import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { env } from '../config/env';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Accepts `Name <address>` or a bare address. */
export function parseSender(from: string) {
  const m = from.trim().match(/^(.*?)\s*<([^<>]+)>$/);
  if (!m) return { Email: from.trim() };
  const name = m[1].replace(/^"|"$/g, '');
  return { Email: m[2].trim(), ...(name ? { Name: name } : {}) };
}

export async function sendWithMailjet(keys: { apiKey: string; secretKey: string }, from: string, mail: Mail) {
  const res = await fetch('https://api.mailjet.com/v3.1/send', {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${keys.apiKey}:${keys.secretKey}`).toString('base64')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ Messages: [{ From: parseSender(from), To: [{ Email: mail.to }], Subject: mail.subject, TextPart: mail.text }] }),
    signal: AbortSignal.timeout(10_000),
  });
  const body: any = await res.json().catch(() => null);
  // The response can echo the message, which may hold a one-time code: report the status only.
  if (!res.ok || body?.Messages?.[0]?.Status !== 'success') throw new Error(`Mailjet ${res.status}`);
}

@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly transport = env.smtpUrl ? nodemailer.createTransport(env.smtpUrl) : null;
  /** Filled only under NODE_ENV=test so tests can read codes without logging them. */
  readonly outbox: Mail[] = [];

  async send(mail: Mail) {
    if (env.nodeEnv === 'test') {
      this.outbox.push(mail);
    } else if (env.mailjet) {
      await sendWithMailjet(env.mailjet, env.mailFrom, mail);
    } else if (this.transport) {
      await this.transport.sendMail({ from: env.mailFrom, ...mail });
    } else if (env.nodeEnv === 'development') {
      this.log.warn(`SMTP not configured. DEV ONLY mail to ${mail.to}: ${mail.subject}\n${mail.text}`);
    } else {
      throw new Error('No mail provider is configured');
    }
  }
}
