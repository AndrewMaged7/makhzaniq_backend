# Roles and permissions

Each route needs specific permissions (listed per endpoint in [API.md](API.md)). The app should hide what the user cannot do, but the server is what enforces it.

## Built-in roles

| Permission | Owner | Admin | WH Manager | WH Employee | Inv. Manager | Accountant | Viewer |
|---|---|---|---|---|---|---|---|
| `organization.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `organization.update` | ✓ | ✓ |  |  |  |  |  |
| `product.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `product.create` | ✓ | ✓ |  |  | ✓ |  |  |
| `product.update` | ✓ | ✓ |  |  | ✓ |  |  |
| `product.delete` | ✓ | ✓ |  |  | ✓ |  |  |
| `category.manage` | ✓ | ✓ |  |  | ✓ |  |  |
| `warehouse.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `warehouse.create` | ✓ | ✓ |  |  |  |  |  |
| `warehouse.update` | ✓ | ✓ | ✓ |  |  |  |  |
| `location.manage` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `inventory.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `inventory.stock_in` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `inventory.stock_out` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `inventory.transfer.create` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `inventory.transfer.approve` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `inventory.transfer.dispatch` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `inventory.transfer.receive` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `inventory.adjust` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `inventory.adjust.approve` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `inventory.count` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `inventory.count.manage` | ✓ | ✓ | ✓ |  | ✓ |  |  |
| `supplier.read` | ✓ | ✓ | ✓ |  | ✓ | ✓ | ✓ |
| `supplier.manage` | ✓ | ✓ |  |  | ✓ |  |  |
| `purchase_order.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `purchase_order.create` | ✓ | ✓ |  |  | ✓ |  |  |
| `purchase_order.approve` | ✓ | ✓ |  |  |  |  |  |
| `purchase_order.receive` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `employee.read` | ✓ | ✓ | ✓ |  |  |  |  |
| `employee.invite` | ✓ | ✓ |  |  |  |  |  |
| `employee.update` | ✓ | ✓ |  |  |  |  |  |
| `role.manage` | ✓ | ✓ |  |  |  |  |  |
| `report.view` | ✓ | ✓ | ✓ |  | ✓ | ✓ | ✓ |
| `report.export` | ✓ | ✓ |  |  | ✓ | ✓ |  |
| `subscription.read` | ✓ | ✓ |  |  |  | ✓ |  |
| `subscription.manage` | ✓ |  |  |  |  |  |  |
| `audit.read` | ✓ | ✓ |  |  |  |  |  |

Warehouse Manager and Warehouse Employee see only the warehouses assigned to them. The other roles see all.

## Custom roles
`POST /roles` with any subset of permissions (`GET /roles/permissions` lists them).

## Rules
- You cannot grant, assign or manage a role with permissions or warehouse reach beyond your own.
- You cannot change your own membership or your own role.
- Only an owner manages owners, support access and ownership transfer.
- The last active owner cannot be removed, suspended or demoted.
- Built-in roles cannot be edited, and a role in use cannot be deleted.
- Self-approval (transfers, adjustments, counts, purchase orders) is blocked while someone else is able to approve. An organization can turn this off in its settings.
