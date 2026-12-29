# Engineering rules

Permanent rules for anyone (person or agent) changing this code.

## Architecture
- One folder per feature in `src/modules`. Controllers only route, validate and call a service. Business rules live in services. Queries shared or complex enough to name live in repositories.
- Every response goes through the envelope interceptor; every error is an `AppError` with a stable `code`.
- Input is a DTO with class-validator. Unknown properties are rejected.

## Security, never break these
- Every route has exactly one of `@Public()`, `@UserRoute()`, `@PlatformRoute()`, `@Can(...)`. The guard rejects routes without one. A new public route must be added to the allowlist in `test/business.e2e-spec.ts` on purpose.
- The organization comes only from `req.tenant`. Never read `organizationId` from a body or query on tenant routes. Every query on tenant data filters by it.
- Filter warehouse data with `warehouseFilter` / `assertWarehouseAccess`. Outside the caller's scope answers 404, not 403.
- Nobody grants or manages more authority than they hold (`roles/authority.ts`). An organization always keeps an active owner.
- Never log or return passwords, OTP codes, hashes, tokens, payment secrets or file contents.
- Payment state changes only from a signature-verified Paymob webhook. Never store card numbers or CVV.
- Sensitive actions write to the audit log in the same transaction.
- New public or credential endpoints get `@RateLimit`.

## Data
- Only `LedgerService` changes stock. The ledger and audit log are append-only (database triggers). Correct mistakes with new entries.
- Lock product rows through `LedgerService.lockProducts` (sorted ids) before reading balances you will change. Use `lockOrganization` for limits, last owner and numbering.
- Quantities and money use `Decimal`, never floating point arithmetic.
- Child rows reference tenant parents with composite keys `(organizationId, id)`.
- Stock movements, receiving, payments and document creation are `@Idempotent()`.
- Do not call external services inside a database transaction. Queue side effects with `JobsService` inside it.

## Migrations
- Add a new `prisma/migrations/NNNN_name/migration.sql`. Never edit an applied one (the runner checks checksums).
- After editing `schema.prisma`, run `npx prisma generate`.

## Done means
`npm run typecheck` and `npm test` pass, a new rule has a test (including the denied case), and docs are updated (`docs/API.md` is generated, see `scripts/generate-api-docs.ts`).

## Business rules
Do not invent them. If a requirement is unclear, ask before making a change that is hard to reverse.
