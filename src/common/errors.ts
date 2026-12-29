import { HttpException } from '@nestjs/common';

export class AppError extends HttpException {
  constructor(status: number, readonly code: string, message: string, readonly details: unknown = {}) {
    super(message, status);
  }
}

export const Errors = {
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Authentication required'),
  forbidden: (message = 'You do not have permission to perform this action') => new AppError(403, 'FORBIDDEN', message),
  notFound: () => new AppError(404, 'NOT_FOUND', 'Resource not found'),
  conflict: (code: string, message: string, details?: unknown) => new AppError(409, code, message, details),
  invalid: (code: string, message: string, details?: unknown) => new AppError(422, code, message, details),
  tooMany: () => new AppError(429, 'RATE_LIMITED', 'Too many requests, try again later'),
};
