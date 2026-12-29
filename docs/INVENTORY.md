# Inventory rules

## Ledger
Every stock change is an immutable transaction with signed lines, written by one service, in the same database transaction as the balance update. Database triggers forbid editing or deleting them. `GET /inventory/reconciliation` compares balances with the ledger.

- **On hand**: physical quantity. **Reserved**: promised to approved transfers. **Available** = on hand - reserved.
- Removing more than available fails with `INSUFFICIENT_STOCK` unless the organization allows negative stock.
- Movements of the same product are serialized with row locks, so two users cannot sell the same unit.
- Retried requests with the same `Idempotency-Key` apply once.
- Quantities have up to 3 decimals.

## Minimum stock
Each warehouse is judged on its own available quantity.
- `PUT /products/{id}/warehouses/{warehouseId}/min-stock {"minStock": 20}` sets the threshold for one warehouse; `null` removes it. Needs `product.update` and access to that warehouse.
- The product's `minStock` is the default for warehouses without their own value. It applies only to warehouses that have held the product or were given a threshold.
- A threshold of 0 means no alert.
- Low-stock report, dashboard count and alerts are per product **and** warehouse. In a product response, `stockStatus` is `LOW_STOCK` if any visible warehouse is short, and `warehouses[]` shows each one.

## Cost
Weighted average cost per product across the organization, updated by opening stock, stock in, purchase receipt, purchase return and reversal.

## Workflows
| Document | States |
| --- | --- |
| Transfer | PENDING_APPROVAL → APPROVED (reserved) → DISPATCHED → PARTIALLY_RECEIVED → RECEIVED; or REJECTED, CANCELLED, CLOSED (remainder returned to source) |
| Adjustment | PENDING → POSTED, REJECTED or CANCELLED |
| Count | DRAFT → IN_PROGRESS → SUBMITTED → APPROVED; rejection returns it to IN_PROGRESS |
| Purchase order | DRAFT → SUBMITTED → APPROVED → PARTIALLY_RECEIVED → RECEIVED or CLOSED; rejection returns it to DRAFT |

- Approval requirements for transfers and adjustments are organization settings.
- A count applies the **difference** between counted and the quantity expected when counting started, so movements made during the count are kept.
- Stock in and stock out can be reversed once (`POST /transactions/{id}/reverse`). Workflow transactions are corrected through their workflow.
- A warehouse with stock or open documents cannot be archived; the same applies to products.
- Responses include `allowedActions` for transfers and purchase orders where the app should show buttons from it.
