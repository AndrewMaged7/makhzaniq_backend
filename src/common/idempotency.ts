import { applyDecorators, CallHandler, ExecutionContext, Injectable, NestInterceptor, UseInterceptors } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { from, lastValueFrom } from 'rxjs';
import { PrismaService } from '../database/prisma.service';
import { AppRequest } from './context';
import { sha256 } from './crypto';
import { AppError, Errors } from './errors';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly db: PrismaService) {}

  intercept(ctx: ExecutionContext, next: CallHandler) {
    return from(this.run(ctx.switchToHttp().getRequest<AppRequest>(), next));
  }

  private async run(req: AppRequest, next: CallHandler) {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[\w-]{8,100}$/.test(key)) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send a unique Idempotency-Key header (8-100 characters)');
    }
    const id = { organizationId: req.tenant!.organizationId, userId: req.tenant!.userId, key };
    const requestHash = sha256(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})}`);
    const where = { organizationId_userId_key: id };
    try {
      await this.db.idempotencyRecord.create({ data: { ...id, requestHash } });
    } catch {
      const prior = await this.db.idempotencyRecord.findUnique({ where });
      if (!prior) throw Errors.conflict('REQUEST_IN_PROGRESS', 'Retry the request');
      if (prior.requestHash !== requestHash) throw Errors.conflict('IDEMPOTENCY_KEY_REUSED', 'This key was used for a different request');
      if (prior.response === null) throw Errors.conflict('REQUEST_IN_PROGRESS', 'The original request is still being processed');
      return prior.response;
    }
    let result: unknown;
    try {
      result = await lastValueFrom(next.handle());
    } catch (e) {
      await this.db.idempotencyRecord.delete({ where });
      throw e;
    }
    await this.db.idempotencyRecord.update({ where, data: { response: JSON.parse(JSON.stringify(result ?? {})), statusCode: 201 } });
    return result;
  }
}

/** For stock movements, receiving and payments: a retried request is executed once. */
export const Idempotent = () => applyDecorators(UseInterceptors(IdempotencyInterceptor), ApiHeader({ name: 'Idempotency-Key', required: true }));
