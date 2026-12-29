# Multi-tenancy

One database, shared tables, every tenant row carries `organizationId`.

## How a request is scoped
1. The client sends `Authorization` and `X-Organization-Id`.
2. `AccessGuard` verifies the token and session.
3. `TenantResolver` loads the caller's **active membership** in that organization from the database, with role permissions and assigned warehouses. Nothing else is taken from the client.
4. Services filter every query by `req.tenant.organizationId` and the warehouse scope.

A foreign organization, or a foreign record, answers `404`. A suspended organization answers `403 ORGANIZATION_SUSPENDED`.

## Second line of defence
Composite foreign keys `(organizationId, id)` make PostgreSQL refuse a row that points at another tenant's record. PostgreSQL row-level security is **not** enabled: isolation relies on the application filters, the foreign keys and the tests.

## Support access
Platform administrators see organization metadata, not business data. Business reports are readable only while an owner's grant is active (1 to 72 hours, revocable), and each read appears in the organization's activity log.

## Switching
A user may belong to several organizations. `GET /organizations` lists them, and `POST /organizations/switch` validates a choice. The app then sends that id in the header.
