# Database schema

PostgreSQL 16. Source of truth: `prisma/schema.prisma` and `prisma/migrations`. This file lists the stored columns.

## Guarantees enforced by the database
- Composite foreign keys `(organizationId, id)` between tenant records.
- `AuditLog`, `InventoryTransaction` and `InventoryTransactionLine` reject UPDATE and DELETE.
- Checks: reserved and location quantities are not negative; transfer and purchase line quantities stay consistent.
- Timestamps are stored in UTC.

## User

| Column | Type |
| --- | --- |
| id | String (primary key) |
| email | String (unique) |
| name | String |
| phone | String? |
| passwordHash | String |
| status | UserStatus = PENDING, ACTIVE, SUSPENDED |
| verifiedAt | DateTime? |
| isPlatformAdmin | Boolean |
| preferences | Json |
| avatarKey | String? |
| avatarMime | String? |
| termsAcceptedAt | DateTime? |
| termsVersion | String? |
| createdAt | DateTime |
| updatedAt | DateTime |

## Session

| Column | Type |
| --- | --- |
| id | String (primary key) |
| userId | String |
| userAgent | String? |
| ip | String? |
| expiresAt | DateTime |
| revokedAt | DateTime? |
| createdAt | DateTime |

Keys: `@@index([userId])`

## RefreshToken

| Column | Type |
| --- | --- |
| id | String (primary key) |
| sessionId | String |
| tokenHash | String (unique) |
| usedAt | DateTime? |
| createdAt | DateTime |

Keys: `@@index([sessionId])`

## OtpChallenge

| Column | Type |
| --- | --- |
| id | String (primary key) |
| purpose | OtpPurpose = VERIFY_EMAIL, RESET_PASSWORD, CHANGE_EMAIL, ADMIN_LOGIN |
| email | String |
| userId | String? |
| codeHash | String |
| pendingPasswordHash | String? |
| pendingName | String? |
| pendingPhone | String? |
| attempts | Int |
| expiresAt | DateTime |
| consumedAt | DateTime? |
| createdAt | DateTime |

Keys: `@@index([email, purpose])`; `@@index([expiresAt])`

## Organization

| Column | Type |
| --- | --- |
| id | String (primary key) |
| name | String |
| businessType | String? |
| email | String? |
| phone | String? |
| website | String? |
| description | String? |
| address | String? |
| currency | String |
| timezone | String |
| taxNumber | String? |
| logoFileId | String? |
| status | OrganizationStatus = ACTIVE, SUSPENDED, PENDING_DELETION, DELETED |
| settings | Json |
| setupStep | Int |
| setupCompleted | Boolean |
| createdById | String |
| createdAt | DateTime |
| updatedAt | DateTime |

## Permission

| Column | Type |
| --- | --- |
| code | String (primary key) |

## Role

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| key | String? |
| name | String |
| description | String? |
| isSystem | Boolean |
| allWarehouses | Boolean |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, name])`

## RolePermission

| Column | Type |
| --- | --- |
| roleId | String |
| permission | String |

Keys: `@@id([roleId, permission])`

## Membership

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| userId | String |
| roleId | String |
| status | MembershipStatus = ACTIVE, SUSPENDED, REMOVED |
| joinedAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, userId])`; `@@unique([organizationId, id])`; `@@index([userId, status])`

## Invitation

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| email | String |
| roleId | String |
| warehouseIds | String[] |
| message | String? |
| tokenHash | String (unique) |
| status | InvitationStatus = PENDING, ACCEPTED, CANCELLED, REVOKED |
| invitedById | String |
| expiresAt | DateTime |
| acceptedAt | DateTime? |
| createdAt | DateTime |

Keys: `@@index([organizationId, status])`; `@@index([email])`

## AuditLog

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String? |
| actorUserId | String? |
| action | String |
| entity | String |
| entityId | String? |
| metadata | Json |
| requestId | String? |
| ip | String? |
| createdAt | DateTime |

Keys: `@@index([organizationId, createdAt])`; `@@index([actorUserId, createdAt])`

## Job

| Column | Type |
| --- | --- |
| id | String (primary key) |
| type | String |
| payload | String |
| runAt | DateTime |
| attempts | Int |
| lockedAt | DateTime? |
| failedAt | DateTime? |
| lastError | String? |
| createdAt | DateTime |

Keys: `@@index([runAt])`

## RateLimit

| Column | Type |
| --- | --- |
| key | String (primary key) |
| count | Int |
| resetAt | DateTime |

## IdempotencyRecord

| Column | Type |
| --- | --- |
| organizationId | String |
| userId | String |
| key | String |
| requestHash | String |
| statusCode | Int? |
| response | Json? |
| createdAt | DateTime |

Keys: `@@id([organizationId, userId, key])`

## Warehouse

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| name | String |
| code | String |
| address | String? |
| city | String? |
| country | String? |
| description | String? |
| managerMembershipId | String? |
| phone | String? |
| email | String? |
| status | RecordStatus = ACTIVE, INACTIVE, ARCHIVED |
| version | Int |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, code])`

## MembershipWarehouse

| Column | Type |
| --- | --- |
| organizationId | String |
| membershipId | String |
| warehouseId | String |

Keys: `@@id([membershipId, warehouseId])`; `@@index([organizationId])`

## WarehouseLocation

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| warehouseId | String |
| parentId | String? |
| type | LocationType = ZONE, AISLE, RACK, SHELF, BIN |
| name | String |
| code | String |
| capacity | Decimal? |
| status | RecordStatus = ACTIVE, INACTIVE, ARCHIVED |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([warehouseId, code])`

## Category

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| name | String |
| description | String? |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, name])`

## Supplier

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| name | String |
| companyName | String? |
| phone | String? |
| email | String? |
| address | String? |
| taxNumber | String? |
| notes | String? |
| status | RecordStatus = ACTIVE, INACTIVE, ARCHIVED |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@index([organizationId, name])`

## Product

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| name | String |
| sku | String |
| barcode | String? |
| description | String? |
| categoryId | String? |
| unit | String |
| purchasePrice | Decimal |
| sellingPrice | Decimal |
| averageCost | Decimal |
| minStock | Decimal |
| imageFileId | String? |
| status | RecordStatus = ACTIVE, INACTIVE, ARCHIVED |
| version | Int |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, sku])`; `@@unique([organizationId, barcode])`; `@@index([organizationId, name])`; `@@index([organizationId, status])`

## ProductSupplier

| Column | Type |
| --- | --- |
| organizationId | String |
| productId | String |
| supplierId | String |

Keys: `@@id([productId, supplierId])`; `@@index([organizationId, supplierId])`

## InventoryBalance

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| warehouseId | String |
| productId | String |
| onHand | Decimal |
| reserved | Decimal |
| minStock | Decimal? |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([warehouseId, productId])`; `@@index([organizationId, productId])`

## LocationBalance

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| locationId | String |
| productId | String |
| quantity | Decimal |

Keys: `@@unique([organizationId, id])`; `@@unique([locationId, productId])`; `@@index([organizationId, productId])`

## InventoryTransaction

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String |
| type | TxType = OPENING, STOCK_IN, STOCK_OUT, TRANSFER_DISPATCH, TRANSFER_RECEIPT, TRANSFER_RETURN, ADJUSTMENT, COUNT, PURCHASE_RECEIPT, PURCHASE_RETURN, RELOCATION, REVERSAL |
| reference | String? |
| reason | String? |
| notes | String? |
| supplierId | String? |
| sourceType | String? |
| sourceId | String? |
| reversalOfId | String? (unique) |
| createdById | String |
| occurredAt | DateTime |
| createdAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, number])`; `@@index([organizationId, occurredAt])`

## InventoryTransactionLine

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| transactionId | String |
| productId | String |
| warehouseId | String |
| locationId | String? |
| quantity | Decimal |
| unitCost | Decimal |
| productName | String |
| sku | String |

Keys: `@@unique([organizationId, id])`; `@@index([organizationId, warehouseId, productId])`; `@@index([transactionId])`; `@@index([organizationId, productId])`

## StockTransfer

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String |
| sourceWarehouseId | String |
| destinationWarehouseId | String |
| status | TransferStatus = PENDING_APPROVAL, APPROVED, DISPATCHED, PARTIALLY_RECEIVED, RECEIVED, CLOSED, REJECTED, CANCELLED |
| notes | String? |
| decisionReason | String? |
| requestedById | String |
| approvedById | String? |
| approvedAt | DateTime? |
| dispatchedAt | DateTime? |
| completedAt | DateTime? |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, number])`; `@@index([organizationId, status])`

## StockTransferLine

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| transferId | String |
| productId | String |
| quantity | Decimal |
| receivedQuantity | Decimal |
| returnedQuantity | Decimal |
| unitCost | Decimal |

Keys: `@@unique([organizationId, id])`; `@@unique([transferId, productId])`

## StockAdjustment

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String |
| warehouseId | String |
| locationId | String? |
| productId | String |
| quantity | Decimal |
| reason | String |
| notes | String? |
| evidenceFileId | String? |
| status | AdjustmentStatus = PENDING, POSTED, REJECTED, CANCELLED |
| requestedById | String |
| decidedById | String? |
| decisionReason | String? |
| transactionId | String? |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, number])`; `@@index([organizationId, status])`

## StockCount

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String |
| warehouseId | String |
| status | CountStatus = DRAFT, IN_PROGRESS, SUBMITTED, APPROVED, CANCELLED |
| notes | String? |
| assigneeIds | String[] |
| createdById | String |
| decidedById | String? |
| decisionReason | String? |
| startedAt | DateTime? |
| submittedAt | DateTime? |
| completedAt | DateTime? |
| transactionId | String? |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, number])`; `@@index([organizationId, status])`

## StockCountLine

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| countId | String |
| productId | String |
| expectedQuantity | Decimal |
| countedQuantity | Decimal? |
| notes | String? |

Keys: `@@unique([organizationId, id])`; `@@unique([countId, productId])`

## PurchaseOrder

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String |
| supplierId | String |
| warehouseId | String |
| status | PoStatus = DRAFT, SUBMITTED, APPROVED, PARTIALLY_RECEIVED, RECEIVED, CLOSED, CANCELLED |
| currency | String |
| subtotal | Decimal |
| discountTotal | Decimal |
| taxTotal | Decimal |
| total | Decimal |
| notes | String? |
| supplierSnapshot | Json |
| orderDate | DateTime |
| expectedDate | DateTime? |
| createdById | String |
| approvedById | String? |
| approvedAt | DateTime? |
| version | Int |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, number])`; `@@index([organizationId, status])`; `@@index([organizationId, supplierId])`

## PurchaseOrderLine

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| purchaseOrderId | String |
| productId | String |
| productName | String |
| sku | String |
| orderedQuantity | Decimal |
| receivedQuantity | Decimal |
| returnedQuantity | Decimal |
| unitPrice | Decimal |
| discountPercent | Decimal |
| taxPercent | Decimal |
| lineTotal | Decimal |

Keys: `@@unique([organizationId, id])`; `@@index([purchaseOrderId])`

## GoodsReceipt

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String |
| purchaseOrderId | String |
| transactionId | String |
| notes | String? |
| receivedById | String |
| createdAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, number])`

## Counter

| Column | Type |
| --- | --- |
| organizationId | String |
| key | String |
| value | Int |

Keys: `@@id([organizationId, key])`

## StoredFile

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| purpose | String |
| entityId | String |
| originalName | String |
| mimeType | String |
| size | Int |
| sha256 | String |
| storageKey | String (unique) |
| uploadedById | String |
| createdAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@index([organizationId, purpose, entityId])`

## Notification

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| userId | String |
| type | String |
| title | String |
| body | String |
| resourceType | String? |
| resourceId | String? |
| eventKey | String |
| readAt | DateTime? |
| createdAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, userId, eventKey])`; `@@index([organizationId, userId, readAt])`

## NotificationPreference

| Column | Type |
| --- | --- |
| organizationId | String |
| userId | String |
| type | String |
| inApp | Boolean |
| email | Boolean |

Keys: `@@id([organizationId, userId, type])`

## ReportExport

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| userId | String |
| type | String |
| format | String |
| params | Json |
| status | ExportStatus = PENDING, READY, FAILED |
| fileId | String? |
| error | String? |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@index([organizationId, userId])`

## SubscriptionPlan

| Column | Type |
| --- | --- |
| id | String (primary key) |
| code | String (unique) |
| name | String |
| currency | String |
| priceMonthly | Int |
| priceYearly | Int |
| maxWarehouses | Int? |
| maxMembers | Int? |
| maxProducts | Int? |
| active | Boolean |
| createdAt | DateTime |
| updatedAt | DateTime |

## Subscription

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| planId | String |
| pendingPlanId | String? |
| status | SubStatus = TRIALING, ACTIVE, PAST_DUE, CANCELLED, EXPIRED |
| interval | BillingInterval = MONTHLY, YEARLY |
| currentPeriodStart | DateTime |
| currentPeriodEnd | DateTime? |
| cancelAtPeriodEnd | Boolean |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId])`

## Invoice

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| number | String (unique) |
| planId | String |
| interval | BillingInterval = MONTHLY, YEARLY |
| amountMinor | Int |
| currency | String |
| status | InvoiceStatus = PENDING, PAID, FAILED, REFUNDED, VOID |
| providerOrderId | String? (unique) |
| providerTransactionId | String? |
| checkoutUrl | String? |
| paidAt | DateTime? |
| periodStart | DateTime? |
| periodEnd | DateTime? |
| createdById | String |
| createdAt | DateTime |
| updatedAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@index([organizationId, createdAt])`

## PaymentEvent

| Column | Type |
| --- | --- |
| id | String (primary key) |
| eventKey | String (unique) |
| payloadHash | String |
| createdAt | DateTime |

## PaymentMethod

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| tokenEncrypted | String |
| tokenHash | String |
| maskedPan | String |
| brand | String |
| isDefault | Boolean |
| createdAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@unique([organizationId, tokenHash])`

## SupportAccessGrant

| Column | Type |
| --- | --- |
| id | String (primary key) |
| organizationId | String |
| grantedById | String |
| reason | String |
| expiresAt | DateTime |
| revokedAt | DateTime? |
| createdAt | DateTime |

Keys: `@@unique([organizationId, id])`; `@@index([organizationId, expiresAt])`
