import { Global, Injectable, Logger, Module, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { decrypt, encrypt } from '../common/crypto';
import { env } from '../config/env';
import { PrismaService, Tx } from '../database/prisma.service';
import { Mail, MailService } from '../integrations/mail.service';
import { PushService } from '../integrations/push.service';

type Handler = (payload: any) => Promise<void>;

/**
 * Transactional outbox on PostgreSQL: a job is enqueued in the same transaction as the change that
 * caused it, and claimed with SKIP LOCKED so any number of workers can run.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Jobs');
  private readonly handlers = new Map<string, Handler>();
  private readonly schedules: { everyMs: number; run: () => Promise<unknown> }[] = [];
  private timers: NodeJS.Timeout[] = [];
  private busy = false;

  constructor(private readonly db: PrismaService, mail: MailService) {
    this.register('mail', (m: Mail) => mail.send(m));
  }

  register(type: string, handler: Handler) {
    this.handlers.set(type, handler);
  }

  schedule(everyMs: number, run: () => Promise<unknown>) {
    this.schedules.push({ everyMs, run });
  }

  async enqueue(type: string, payload: unknown, tx: Tx = this.db) {
    await tx.job.create({ data: { type, payload: encrypt(JSON.stringify(payload)) } });
  }

  mail(mail: Mail, tx?: Tx) {
    return this.enqueue('mail', mail, tx);
  }

  async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const [job] = await this.db.$queryRaw<{ id: string; type: string; payload: string; attempts: number }[]>`
          UPDATE "Job" SET "lockedAt" = (now() AT TIME ZONE 'UTC'), attempts = attempts + 1
          WHERE id = (
            SELECT id FROM "Job"
            WHERE "failedAt" IS NULL AND "runAt" <= (now() AT TIME ZONE 'UTC')
              AND ("lockedAt" IS NULL OR "lockedAt" < (now() AT TIME ZONE 'UTC') - interval '10 minutes')
            ORDER BY "runAt" FOR UPDATE SKIP LOCKED LIMIT 1)
          RETURNING id, type, payload, attempts`;
        if (!job) return;
        try {
          const handler = this.handlers.get(job.type);
          if (!handler) throw new Error(`No handler for ${job.type}`);
          await handler(JSON.parse(decrypt(job.payload)));
          await this.db.job.delete({ where: { id: job.id } });
        } catch (e) {
          const final = job.attempts >= 5;
          // Only our own "<provider> <status>" messages are printed: other errors could quote a recipient or a code.
          const { name, message } = e as Error;
          const reason = /^(Mailjet|FCM|Google sign-in) \d{3}$/.test(message) ? message : name;
          this.log.error(`Job ${job.id} (${job.type}) attempt ${job.attempts} failed: ${reason}`);
          await this.db.job.update({
            where: { id: job.id },
            data: {
              lockedAt: null,
              lastError: (e as Error).name,
              failedAt: final ? new Date() : null,
              runAt: new Date(Date.now() + job.attempts ** 2 * 30_000),
            },
          });
        }
      }
    } finally {
      this.busy = false;
    }
  }

  onApplicationBootstrap() {
    if (!env.runWorker || env.nodeEnv === 'test') return;
    const safe = (f: () => Promise<unknown>) => () => void f().catch((e) => this.log.error(`Scheduled task failed: ${e.name}`));
    this.timers.push(setInterval(safe(() => this.drain()), 2000));
    for (const s of this.schedules) this.timers.push(setInterval(safe(s.run), s.everyMs));
    this.timers.push(setInterval(safe(() => this.cleanup()), 3_600_000));
  }

  async cleanup() {
    const now = new Date();
    const dayAgo = new Date(Date.now() - 86_400_000);
    await this.db.otpChallenge.deleteMany({ where: { expiresAt: { lt: dayAgo } } });
    await this.db.rateLimit.deleteMany({ where: { resetAt: { lt: dayAgo } } });
    await this.db.session.deleteMany({ where: { expiresAt: { lt: now } } });
    await this.db.idempotencyRecord.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * 86_400_000) } } });
  }

  onApplicationShutdown() {
    this.timers.forEach(clearInterval);
  }
}

@Global()
@Module({ providers: [JobsService, MailService, PushService], exports: [JobsService, MailService, PushService] })
export class JobsModule {}
