import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { env } from '../config/env';

export interface Mail {
  to: string;
  subject: string;
  text: string;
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
    } else if (this.transport) {
      await this.transport.sendMail({ from: env.mailFrom, ...mail });
    } else if (env.nodeEnv === 'development') {
      this.log.warn(`SMTP not configured. DEV ONLY mail to ${mail.to}: ${mail.subject}\n${mail.text}`);
    } else {
      throw new Error('SMTP_URL is not configured');
    }
  }
}
