import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation } from '@nestjs/swagger';
import type { Permission } from '../modules/roles/permissions';

export const ACCESS_KEY = 'access';
export type Access =
  | { kind: 'public' }
  | { kind: 'user' }
  | { kind: 'platform' }
  | { kind: 'tenant'; permissions: Permission[] };

/** Every route must carry exactly one of these. Routes without one are rejected by AccessGuard. */
export const Public = () => applyDecorators(SetMetadata(ACCESS_KEY, { kind: 'public' } as Access), ApiOperation({ description: 'Public endpoint' }));

export const UserRoute = () =>
  applyDecorators(SetMetadata(ACCESS_KEY, { kind: 'user' } as Access), ApiBearerAuth(), ApiOperation({ description: 'Requires a signed-in user' }));

/** Usable on a controller class, so no method-only Swagger decorators here. */
export const PlatformRoute = () => applyDecorators(SetMetadata(ACCESS_KEY, { kind: 'platform' } as Access), ApiBearerAuth());

/** Tenant route: active membership plus ALL listed permissions (none listed = any active member). */
export const Can = (...permissions: Permission[]) =>
  applyDecorators(
    SetMetadata(ACCESS_KEY, { kind: 'tenant', permissions } as Access),
    ApiBearerAuth(),
    ApiHeader({ name: 'X-Organization-Id', required: true }),
    ApiOperation({ description: `Active organization member. Permissions: ${permissions.join(', ') || 'none'}` }),
  );

export const RATE_KEY = 'rate';
export const RateLimit = (limit: number, windowSeconds: number) => SetMetadata(RATE_KEY, { limit, windowSeconds });

/** Writes that stay possible after the trial or subscription ends: paying, and removing people's access. */
export const ALLOW_LAPSED_KEY = 'allowLapsed';
export const AllowLapsed = () => SetMetadata(ALLOW_LAPSED_KEY, true);
