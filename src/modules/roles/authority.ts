import { TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';

interface RoleShape {
  key: string | null;
  allWarehouses: boolean;
  permissions: { permission: string }[];
}

/** Privilege-escalation rule: nobody may grant or manage authority greater than their own. */
export function assertCanManageRole(actor: TenantContext, role: RoleShape) {
  if (role.key === 'owner' && actor.roleKey !== 'owner') throw Errors.forbidden('Only an owner can manage owners');
  if (!role.permissions.every((p) => actor.permissions.has(p.permission as never))) {
    throw Errors.forbidden('This role has permissions that you do not have');
  }
  if (role.allWarehouses && actor.warehouseIds !== null) throw Errors.forbidden('This role covers warehouses outside your scope');
}

export function assertWarehouseSubset(actor: TenantContext, warehouseIds: string[]) {
  if (actor.warehouseIds && !warehouseIds.every((w) => actor.warehouseIds!.includes(w))) {
    throw Errors.forbidden('You cannot assign warehouses outside your scope');
  }
}
