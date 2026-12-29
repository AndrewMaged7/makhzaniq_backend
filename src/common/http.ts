import { ArgumentsHost, CallHandler, Catch, ExceptionFilter, ExecutionContext, HttpException, Injectable, Logger, NestInterceptor, ValidationError, ValidationPipe, StreamableFile, PipeTransform, ArgumentMetadata } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { map } from 'rxjs';
import { AppRequest } from './context';
import { AppError } from './errors';

export class Paged<T> {
  constructor(readonly items: T[], readonly meta: { page: number; limit: number; total: number }) {}
}

@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    return next.handle().pipe(
      map((value) => {
        if (value instanceof StreamableFile) return value;
        const paged = value instanceof Paged;
        return {
          success: true,
          message: 'Operation completed successfully',
          data: paged ? value.items : (value ?? {}),
          meta: { requestId: req.requestId, ...(paged ? { ...value.meta, totalPages: Math.ceil(value.meta.total / value.meta.limit) } : {}) },
        };
      }),
    );
  }
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<AppRequest>();
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'Something went wrong';
    let details: unknown = {};

    if (exception instanceof AppError) {
      status = exception.getStatus();
      ({ code, message, details } = exception);
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2003', 'P2025'].includes(exception.code)) {
      [status, code, message] =
        exception.code === 'P2002' ? [409, 'DUPLICATE', 'A record with the same value already exists']
        : exception.code === 'P2003' ? [409, 'REFERENCE_CONFLICT', 'The record is referenced by, or references, another record']
        : [404, 'NOT_FOUND', 'Resource not found'];
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = status === 404 ? 'NOT_FOUND' : status === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST';
      message = status === 404 ? 'Resource not found' : status === 413 ? 'Payload too large' : 'Bad request';
    } else if (isBodyParserError(exception)) {
      status = exception.status;
      code = 'BAD_REQUEST';
      message = 'Malformed request body';
    } else {
      // Log type and stack only: messages of database errors can echo request values.
      const e = exception as Error;
      this.log.error(`[${req.requestId}] ${e?.name}: ${e?.stack?.split('\n').filter((l) => l.trim().startsWith('at ')).join('\n')}`);
    }
    http.getResponse<Response>().status(status).json({ success: false, message, error: { code, details }, meta: { requestId: req.requestId } });
  }
}

const isBodyParserError = (e: unknown): e is { status: number; type: string } =>
  typeof e === 'object' && e !== null && 'type' in e && 'status' in e && (e as { status: number }).status < 500;

function flatten(errors: ValidationError[], prefix = ''): Record<string, string[]> {
  return errors.reduce((acc, e) => {
    const path = prefix + e.property;
    if (e.constraints) acc[path] = Object.values(e.constraints);
    if (e.children?.length) Object.assign(acc, flatten(e.children, `${path}.`));
    return acc;
  }, {} as Record<string, string[]>);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_KEY = /(^id|Id|Ids)$/;

function lowerIds(value: unknown, isId: boolean): unknown {
  if (typeof value === 'string') return isId && UUID.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map((v) => lowerIds(v, isId));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, lowerIds(v, ID_KEY.test(k))]));
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === null) return lowerIds({ ...value }, isId);
  return value;
}

/**
 * PostgreSQL treats UUIDs case-insensitively but JavaScript comparisons do not, so ids are
 * canonicalised before any "is this me / the same record" rule sees them.
 */
@Injectable()
export class CanonicalIdPipe implements PipeTransform {
  transform(value: unknown, meta: ArgumentMetadata) {
    if (meta.type === 'custom') return value;
    return lowerIds(value, !!meta.data && ID_KEY.test(meta.data));
  }
}

export const validationPipe = () =>
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    validationError: { target: false, value: false },
    exceptionFactory: (errors) => new AppError(422, 'VALIDATION_ERROR', 'Validation failed', flatten(errors)),
  });
