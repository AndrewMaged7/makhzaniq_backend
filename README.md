# WMS Backend

Multi-tenant SaaS Warehouse Management System API. NestJS 11, PostgreSQL 16, Prisma 6, Paymob.

## Quick start

Requirements: Node 20.19+ (22 LTS recommended: Node 20 no longer gets security updates), PostgreSQL 16 or newer (tested on 16).

```bash
npm ci
npx prisma generate
cp .env.example .env        # set DATABASE_URL, JWT_SECRET, APP_SECRET
npm run build
node --env-file=.env dist/scripts/migrate.js
node --env-file=.env dist/src/main.js
```

- API: `http://localhost:3000/api/v1`
- Swagger UI (not in production): `http://localhost:3000/api/docs`
- Health: `GET /api/v1/health`

Without `SMTP_URL`, development prints emails (and their OTP codes) to the log.

Platform administrator: register and verify a normal account, then on the server run
`node --env-file=.env dist/scripts/create-platform-admin.js you@example.com` (`--revoke` to remove).

## Tests

The tests drop and recreate a database named `wms_test`. The role in `TEST_DATABASE_URL`
(default `postgresql://wms:wms@localhost:5432/wms_test`) needs `CREATEDB`. Never point it at real data.

```bash
npm test
npm run typecheck
```

## Documentation

| File | Content |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Permanent architecture and coding rules |
| [docs/API.md](docs/API.md) | Every endpoint with request and response examples (for the Flutter app) |
| [docs/openapi.json](docs/openapi.json) | OpenAPI schema |
| [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md) | Accounts, OTP, sessions |
| [docs/MULTI_TENANCY.md](docs/MULTI_TENANCY.md) | Tenant isolation |
| [docs/PERMISSIONS.md](docs/PERMISSIONS.md) | Roles and permissions |
| [docs/INVENTORY.md](docs/INVENTORY.md) | Stock rules and workflows |
| [docs/BILLING.md](docs/BILLING.md) | Plans, Paymob, going live |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Production checklist |

## Layout

```
src/common        guard, errors, envelope, validation, crypto, rate limit, idempotency
src/config        environment validation (refuses to start when unsafe)
src/database      Prisma service
src/jobs          transactional job queue (mail, report exports, scheduled work)
src/modules/<feature>   controller, service, dto, repository
prisma            schema and SQL migrations
scripts           migrate, create-platform-admin, generate-api-docs
test              end-to-end tests against a real PostgreSQL
```

## Known limitations

- Paymob has been run in test mode only (payment and full refund). See docs/BILLING.md before taking money.
- **Plan prices and limits are placeholders.** Edit them through `/platform/plans`.
- Renewal is manual (the customer pays each period). No auto-charge, no proration.
- Files are stored on local disk: use one server, or replace `StorageService` with object storage.
- No malware scanning of uploads. Push notifications need a Firebase project (docs/PUSH.md).
- PDF reports support Arabic (bundled DejaVu Sans, see assets/fonts). Column headings are English.
- Report date filters are in UTC.
