import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { PrismaService } from '../database/prisma.service';
import { TenantResolver } from '../modules/organizations/tenant.resolver';
import { AppRequest } from './context';
import { BillingLimits } from '../modules/billing/limits.service';
import { Access, ACCESS_KEY, ALLOW_LAPSED_KEY } from './decorators';
import { AppError, Errors } from './errors';

/** Single choke point: authentication → active session → membership → permissions. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly db: PrismaService,
    private readonly tenants: TenantResolver,
    private readonly billing: BillingLimits,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!access) throw Errors.forbidden(); // fail closed
    if (access.kind === 'public') return true;

    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw Errors.unauthenticated();
    let payload: { sub: string; sid: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw Errors.unauthenticated();
    }
    // Checked on every request so logout, password change and suspension take effect immediately.
    const session = await this.db.session.findFirst({
      where: { id: payload.sid, userId: payload.sub, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { user: { select: { email: true, status: true, isPlatformAdmin: true } } },
    });
    if (!session) throw Errors.unauthenticated();
    if (session.user.status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is not active');
    req.auth = { userId: payload.sub, sessionId: payload.sid, email: session.user.email, isPlatformAdmin: session.user.isPlatformAdmin };

    if (access.kind === 'platform') {
      if (!req.auth.isPlatformAdmin) throw Errors.forbidden();
      return true;
    }
    if (access.kind === 'tenant') {
      const orgId = req.headers['x-organization-id'];
      if (typeof orgId !== 'string' || !isUUID(orgId)) {
        throw new AppError(400, 'ORGANIZATION_REQUIRED', 'A valid X-Organization-Id header is required');
      }
      req.tenant = await this.tenants.resolve(req.auth.userId, orgId.toLowerCase());
      if (!access.permissions.every((p) => req.tenant!.permissions.has(p))) throw Errors.forbidden();
      // Reading stays open so nobody loses sight of their data.
      if (req.method !== 'GET' && req.method !== 'HEAD' && !this.reflector.getAllAndOverride<boolean>(ALLOW_LAPSED_KEY, [ctx.getHandler(), ctx.getClass()])) {
        if ((await this.billing.effectivePlan(req.tenant.organizationId)).lapsed) {
          throw new AppError(402, 'SUBSCRIPTION_REQUIRED', 'Your free trial or subscription has ended. Subscribe to continue');
        }
      }
    }
    return true;
  }
}
