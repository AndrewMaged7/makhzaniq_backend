import { TenantContext } from './context';
import { Errors } from './errors';

/** A warehouse outside the caller's assignments looks exactly like one that does not exist. */
export function assertWarehouseAccess(t: TenantContext, ...ids: string[]) {
  if (t.warehouseIds && !ids.every((id) => t.warehouseIds!.includes(id))) throw Errors.notFound();
}

/** Prisma filter for a warehouse id column, combining the caller's scope with an optional request filter. */
export function warehouseFilter(t: TenantContext, requested?: string) {
  if (requested) {
    assertWarehouseAccess(t, requested);
    return requested;
  }
  return t.warehouseIds ? { in: t.warehouseIds } : undefined;
}

/** True when the caller's current scope includes everything a stored artefact was built from. */
export function coversScope(t: TenantContext, params: unknown): boolean {
  if (!t.warehouseIds) return true;
  const scope = (params as { scope?: string[] | null } | null)?.scope;
  return Array.isArray(scope) && scope.every((w) => t.warehouseIds!.includes(w));
}
