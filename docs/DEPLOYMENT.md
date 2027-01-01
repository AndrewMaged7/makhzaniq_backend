# Deployment

## Docker (single server)
```bash
cp .env.example .env      # fill production values
export POSTGRES_PASSWORD=$(openssl rand -hex 24)   # keep it: the database is created with it
docker compose up -d --build
```
Migrations run automatically at start. The API listens on `127.0.0.1:3000`: put a TLS reverse proxy in front and set `TRUST_PROXY_HOPS=1`.

The Docker files have not been built in the development environment: do a test build first.

## Without Docker
`npm ci && npx prisma generate && npm run build`, then `npm run migrate` and `npm start` with the variables in the environment, from the project directory, under a process manager.

## Checklist before real users
- [ ] `NODE_ENV=production` (requires https URLs and SMTP, hides Swagger)
- [ ] New random `JWT_SECRET` and `APP_SECRET`, stored outside the repository
- [ ] Database not reachable from the internet, TLS to it if it is on another host
- [ ] Automated database **and** `STORAGE_DIR` backups, and one tested restore
- [ ] `CORS_ORIGINS` lists only your web app
- [ ] `TRUST_PROXY_HOPS` matches your proxies (check that audit entries show real client IPs)
- [ ] Email delivery tested (register a real account)
- [ ] Real plan prices; Paymob test checklist in BILLING.md passed, then live keys
- [ ] Log collection and an alert on `/api/v1/health` and on 5xx errors
- [ ] A platform administrator created, with a strong password
- [ ] An external security review or penetration test

## Scaling
The API is stateless apart from uploaded files: move `StorageService` to S3-compatible storage before running a second instance. Rate limits, idempotency and the job queue already live in PostgreSQL. `RUN_WORKER=false` disables background work on an instance.

## Railway
- Deploys from the `Dockerfile`; migrations run at start. Health check path: `/api/v1/health`.
- SMTP is blocked below the Pro plan: set `MAILJET_API_KEY` and `MAILJET_SECRET_KEY` instead of `SMTP_URL`.
- Mount a volume at `/app/storage` and set `RAILWAY_RUN_UID=0`, because the volume is not writable by the image's `node` user.
