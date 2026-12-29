import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ParseUUIDPipe } from '@nestjs/common';
import { Errors } from './errors';

export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsString() @MaxLength(30) sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

export const skipTake = (q: PageQuery) => ({ skip: (q.page - 1) * q.limit, take: q.limit });

/** Only allow-listed columns can be used for sorting. */
export function orderBy<T extends string>(q: PageQuery, allowed: readonly T[], fallback: T, dir: 'asc' | 'desc' = 'desc') {
  if (q.sortBy && !allowed.includes(q.sortBy as T)) throw Errors.invalid('INVALID_SORT', 'Unsupported sort field', { allowed });
  return [{ [(q.sortBy as T) ?? fallback]: q.sortDir ?? dir }, { id: 'asc' as const }] as any;
}

export const contains = (search: string) => ({ contains: search, mode: 'insensitive' as const });

/** A malformed id is indistinguishable from a missing one. */
export const UuidPipe = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });
