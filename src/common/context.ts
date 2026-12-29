import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Permission } from '../modules/roles/permissions';

export interface AuthUser {
  userId: string;
  sessionId: string;
  email: string;
  isPlatformAdmin: boolean;
}

export interface TenantContext {
  organizationId: string;
  userId: string;
  membershipId: string;
  roleKey: string | null;
  permissions: ReadonlySet<Permission>;
  /** null = every warehouse of the organization */
  warehouseIds: string[] | null;
}

export type AppRequest = Request & { requestId: string; auth?: AuthUser; tenant?: TenantContext };

const fromRequest = <K extends 'auth' | 'tenant'>(k: K) =>
  createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>()[k]);

export const Auth = fromRequest('auth');
export const Tenant = fromRequest('tenant');

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => {
  const r = ctx.switchToHttp().getRequest<AppRequest>();
  return { ip: r.ip, userAgent: r.headers['user-agent']?.slice(0, 200), requestId: r.requestId };
});
