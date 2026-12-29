import { CanActivate, ExecutionContext, Global, Injectable, Module } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../database/prisma.service';
import { AppRequest } from './context';
import { RATE_KEY } from './decorators';
import { sha256 } from './crypto';
import { Errors } from './errors';

@Injectable()
export class RateLimiter {
  constructor(private readonly db: PrismaService) {}

  /** Shared across API instances: one atomic upsert per hit. */
  async hit(key: string, limit: number, windowSeconds: number): Promise<void> {
    const rows = await this.db.$queryRaw<{ count: number }[]>`
      INSERT INTO "RateLimit" (key, count, "resetAt")
      VALUES (${sha256(key)}, 1, (now() AT TIME ZONE 'UTC') + make_interval(secs => ${windowSeconds}))
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN "RateLimit"."resetAt" < (now() AT TIME ZONE 'UTC') THEN 1 ELSE "RateLimit".count + 1 END,
        "resetAt" = CASE WHEN "RateLimit"."resetAt" < (now() AT TIME ZONE 'UTC') THEN EXCLUDED."resetAt" ELSE "RateLimit"."resetAt" END
      RETURNING count`;
    if (rows[0].count > limit) throw Errors.tooMany();
  }

  async clear(key: string) {
    await this.db.rateLimit.deleteMany({ where: { key: sha256(key) } });
  }
}

/** Cheap per-instance flood protection on every route, plus strict shared limits where @RateLimit is set. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly memory = new Map<string, { count: number; reset: number }>();

  constructor(private readonly reflector: Reflector, private readonly limiter: RateLimiter) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const ip = req.ip ?? 'unknown';
    const now = Date.now();
    if (this.memory.size > 50_000) this.memory.clear();
    let slot = this.memory.get(ip);
    if (!slot || slot.reset < now) this.memory.set(ip, (slot = { count: 0, reset: now + 60_000 }));
    if (++slot.count > Number(process.env.GLOBAL_RATE_LIMIT ?? 600)) throw Errors.tooMany();

    const strict = this.reflector.get<{ limit: number; windowSeconds: number }>(RATE_KEY, ctx.getHandler());
    if (strict) await this.limiter.hit(`ip:${ip}:${ctx.getClass().name}.${ctx.getHandler().name}`, strict.limit, strict.windowSeconds);
    return true;
  }
}

@Global()
@Module({ providers: [RateLimiter], exports: [RateLimiter] })
export class RateLimitModule {}
