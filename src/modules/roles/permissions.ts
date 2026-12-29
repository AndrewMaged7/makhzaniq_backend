export const PERMISSIONS = [
  'organization.read', 'organization.update',
  'product.read', 'product.create', 'product.update', 'product.delete', 'category.manage',
  'warehouse.read', 'warehouse.create', 'warehouse.update', 'location.manage',
  'inventory.read', 'inventory.stock_in', 'inventory.stock_out',
  'inventory.transfer.create', 'inventory.transfer.approve', 'inventory.transfer.dispatch', 'inventory.transfer.receive',
  'inventory.adjust', 'inventory.adjust.approve', 'inventory.count', 'inventory.count.manage',
  'supplier.read', 'supplier.manage',
  'purchase_order.read', 'purchase_order.create', 'purchase_order.approve', 'purchase_order.receive',
  'employee.read', 'employee.invite', 'employee.update', 'role.manage',
  'report.view', 'report.export',
  'subscription.read', 'subscription.manage',
  'audit.read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

interface RoleTemplate {
  key: string;
  name: string;
  allWarehouses: boolean;
  permissions: readonly Permission[];
}

const reads: Permission[] = ['organization.read', 'product.read', 'warehouse.read', 'inventory.read'];
const floor: Permission[] = [...reads, 'inventory.stock_in', 'inventory.stock_out', 'inventory.count', 'inventory.transfer.receive', 'purchase_order.read', 'purchase_order.receive'];

export const SYSTEM_ROLES: readonly RoleTemplate[] = [
  { key: 'owner', name: 'Owner', allWarehouses: true, permissions: PERMISSIONS },
  { key: 'admin', name: 'Admin', allWarehouses: true, permissions: PERMISSIONS.filter((p) => p !== 'subscription.manage') },
  {
    key: 'warehouse_manager', name: 'Warehouse Manager', allWarehouses: false,
    permissions: [...floor, 'warehouse.update', 'location.manage', 'inventory.transfer.create', 'inventory.transfer.approve', 'inventory.transfer.dispatch', 'inventory.adjust', 'inventory.adjust.approve', 'inventory.count.manage', 'employee.read', 'supplier.read', 'report.view'],
  },
  { key: 'warehouse_employee', name: 'Warehouse Employee', allWarehouses: false, permissions: floor },
  {
    key: 'inventory_manager', name: 'Inventory Manager', allWarehouses: true,
    permissions: [...floor, 'product.create', 'product.update', 'product.delete', 'category.manage', 'location.manage', 'inventory.transfer.create', 'inventory.transfer.approve', 'inventory.transfer.dispatch', 'inventory.adjust', 'inventory.adjust.approve', 'inventory.count.manage', 'supplier.read', 'supplier.manage', 'purchase_order.create', 'report.view', 'report.export'],
  },
  {
    key: 'accountant', name: 'Accountant', allWarehouses: true,
    permissions: [...reads, 'supplier.read', 'purchase_order.read', 'report.view', 'report.export', 'subscription.read'],
  },
  { key: 'viewer', name: 'Viewer', allWarehouses: true, permissions: [...reads, 'supplier.read', 'purchase_order.read', 'report.view'] },
];
