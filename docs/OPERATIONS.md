# Operations Guide

## Prerequisites

- Node.js 22+ (verified on Node 24.14.1 on Windows 11, x64)
- npm 10+
- PostgreSQL 16+ reachable from the app (local service, container, or managed instance)
- A role that can create tables in the target database; `db:create` additionally needs permission to create databases

No Docker or external application service is required by the repository, but PostgreSQL is a required runtime dependency.

### Local portable cluster (this workspace)

This workspace keeps a portable PostgreSQL 16.9 cluster under `D:\Ledger\.pg` (gitignored) on port **55432**. If it is not running after a reboot:

```powershell
& 'D:\Ledger\.pg\pgsql\bin\pg_ctl.exe' status -D 'D:\Ledger\.pg\data'
& 'D:\Ledger\.pg\pgsql\bin\pg_ctl.exe' start -D 'D:\Ledger\.pg\data' -l 'D:\Ledger\.pg\pg.log' -o '"-p 55432"'
& 'D:\Ledger\.pg\pgsql\bin\pg_ctl.exe' stop -D 'D:\Ledger\.pg\data' -m fast
```

If port 55432 is occupied, choose another free port and update `DATABASE_URL` in `.env.local`; the test, E2E and benchmark databases default to sibling databases on the same server (`TEST_DATABASE_URL`, `E2E_DATABASE_URL` and `BENCH_DATABASE_URL` only when overriding).

## Configuration

Copy `.env.example` to `.env.local` for local use, or inject environment variables from your platform.

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | `postgresql://postgres@127.0.0.1:55432/ledger` | PostgreSQL connection string for the application |
| `TEST_DATABASE_URL` | for tests on a non-default server | `…:55432/ledger_test` | Vitest database; tests truncate its tables |
| `E2E_DATABASE_URL` | for E2E on a non-default server | `…:55432/ledger_e2e` | Playwright database; the E2E server resets it |
| `BENCH_DATABASE_URL` | for bench on a non-default server | `…:55432/ledger_bench` | Benchmark database; reset by `npm run bench` |
| `PGPOOL_MAX` | no | `10` | Maximum `pg` pool connections per app process |
| `LEDGER_AUDIT_KEY` | yes in production | dev fallback | HMAC key for the audit hash chain; changing it invalidates verification of existing history |
| `LEDGER_INTERNAL_TOKEN` | for outbox endpoint | none → 503 | Bearer token for `/api/internal/outbox` and detailed health |
| `LEDGER_TRUST_PROXY` | behind a trustworthy proxy | `false` | Trust `X-Forwarded-For`/`X-Real-IP` for rate limiting and audit IP |
| `LEDGER_DEMO_MODE` | no | `false` | Show a visible "Demo data" badge; enable only for seeded demo workspaces |
| `LEDGER_ALLOW_DEMO_SEED` | controlled production demo only | — | Permit `db:seed` in production |
| `NODE_ENV` | platform-managed | — | `production` enables secure cookies, hides demo credentials and internal error detail |

Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Never commit `.env.local` (gitignored). The example values are development placeholders.

## Install, create, migrate, seed, run

```bash
npm install
npm run db:create         # creates the dev, test, E2E and benchmark databases if absent
npm run db:migrate        # idempotent; also runs automatically on first DB access
npm run db:seed           # idempotent demo data; does nothing if Northwind already exists
npm run dev               # http://localhost:3000
```

`db:create` connects to the `postgres` maintenance database on the host/port in each configured URL. It never drops a database. If the configured role cannot create databases, create them manually:

```bash
createdb -h 127.0.0.1 -p 55432 -U postgres ledger
createdb -h 127.0.0.1 -p 55432 -U postgres ledger_test
createdb -h 127.0.0.1 -p 55432 -U postgres ledger_e2e
createdb -h 127.0.0.1 -p 55432 -U postgres ledger_bench
```

Production:

```bash
npm run build
npm run db:migrate
npm run db:seed           # omit for a real workspace
npm run start             # default port 3000; use `npm run start -- -p 3100`
```

`next start` runs in production mode, so cookies are `Secure`. Use HTTPS (or localhost) for login.

### Reset a development database

```bash
# The app may stay running if no request is mid-transaction, but stopping it is safer.
npm run db:reset
npm run db:seed
```

`db:reset` drops and recreates the `public` schema (tables, views, triggers and data) and re-applies migrations. It refuses to run with `NODE_ENV=production` unless `LEDGER_ALLOW_DB_RESET=1` is explicitly set. It never touches other schemas or other databases.

## Health

`GET /api/health`

```json
{
  "status": "ok",
  "service": "ledger",
  "version": "1.0.0",
  "database": { "integrity": "ok" },
  "time": "2026-12-01T20:00:00.000Z"
}
```

Returns 503 when PostgreSQL is unavailable. It exposes no financial records. Sending `Authorization: Bearer $LEDGER_INTERNAL_TOKEN` adds `engine: "postgresql"`, migration count/schema version and outbox backlog for monitors.

## Logging and errors

- Structured JSON logs (`ts`, `level`, `msg`, fields) to stdout/stderr.
- API logs include request id, method, path, status, duration, org and user; request/response bodies are not logged.
- Sensitive keys (password, tokens, cookies, signature, secret) are redacted.
- Errors return a request id to the client; stack traces stay server-side in production.
- Use a log collector that does not index secrets. `x-request-id` is returned for correlation.

## Outbox

Business events are written transactionally. The local consumer logs idempotent deliveries. Dispatch pending events:

```bash
npm run outbox:dispatch
```

or, with the server running:

```bash
curl -X POST http://localhost:3000/api/internal/outbox \
  -H "Authorization: Bearer $LEDGER_INTERNAL_TOKEN"
```

Schedule every minute (Linux cron example):

```cron
* * * * * cd /srv/ledger && /usr/bin/npm run outbox:dispatch >> /var/log/ledger-outbox.log 2>&1
```

Delivery is at-least-once; the consumer is idempotent per `(event, consumer)`. A pending backlog in health means the dispatcher is not running. No external broker/webhook fan-out is implemented; add a consumer deliberately.

## Webhook adapter

Endpoint: `POST /api/v1/webhooks/payments/{orgSlug}`

Headers:

- `x-ledger-timestamp`: Unix seconds
- `x-ledger-signature`: `v1=<hex HMAC-SHA256(organization webhook secret, timestamp + "." + organizationSlug + "." + rawBody)>`

The signing secret is **per organization** (random at creation, shown/rotated in Settings by an owner/admin). The organization slug is part of the signed string, so a signature cannot be replayed against another tenant even if secrets collided.

Reject conditions: missing/invalid signature, timestamp outside ±300s, unknown organization, non-base currency, malformed payload, duplicate event (returns 200 duplicate acknowledgement without a new payment).

Supported events: `payment.succeeded`, `payment.refunded`. Refunds can only come from unapplied funds. Event ids are unique per provider. The webhook is attributed to the organization's first owner for audit/authorization, and the audit label marks it as a webhook.

Test locally with a short Node script or the API test suite (`tests/api.test.ts`), which reads the organization secret from the database fixture.

### Sandbox disclaimer

This is a **local adapter**, not a live integration. No provider account, API key, or real card data exists. All signatures in demos/tests use a development secret and synthetic payloads. Do not store PAN/CVV; the schema has no column for them.

## Backup and recovery

Use PostgreSQL's native tools. A custom-format dump is consistent while the app is running:

```bash
mkdir -p backup
pg_dump "$DATABASE_URL" --format=custom --file="backup/ledger-$(date +%F).dump"
```

For a logically consistent point-in-time strategy at scale, enable WAL archiving / continuous archiving on the PostgreSQL server and test restore procedures. The application does not implement its own backup.

Restore into a clean database:

```bash
# Stop the app or route traffic away first.
pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" backup/ledger-2026-12-01.dump
npm run db:verify
```

Restore checklist:

1. Stop the app (or put it in maintenance mode).
2. Keep the current database for forensics.
3. Restore the dump into the configured database.
4. Apply forward-only migrations with `npm run db:migrate`.
5. Run `npm run db:verify`.
6. Check `/api/health`, sign in, and inspect a recent audit event.

Retention/off-host copies are deployment-specific. The append-only audit chain is tamper-evident, not tamper-proof against a database administrator; export audit events to append-only storage if that threat matters.

## Deployment checklist

- [ ] HTTPS reverse proxy; forward `Host`, `X-Forwarded-For`, and preserve the origin.
- [ ] `NODE_ENV=production` (secure cookies, no error detail).
- [ ] Strong `LEDGER_AUDIT_KEY`, `LEDGER_INTERNAL_TOKEN`, per-organization webhook secrets; secrets injected, not in git.
- [ ] PostgreSQL role is least-privilege and the connection uses TLS where the network is not trusted.
- [ ] `DATABASE_URL` points at a persistent managed database, not an ephemeral filesystem.
- [ ] `PGPOOL_MAX` sized against the database connection limit and number of app instances.
- [ ] Run `npm run db:migrate` as a release step; migrations are transactional and advisory-locked.
- [ ] One app instance is the documented target. Multiple instances share PostgreSQL safely for writes but need shared rate-limit/session storage.
- [ ] Health check `/api/health`; alert on 503 and outbox backlog.
- [ ] Cron/worker for outbox dispatch.
- [ ] PostgreSQL backups, disk-space alerts and a restore drill.
- [ ] External rate limiting at the proxy for login/webhook if exposed.
- [ ] Run `npm run db:verify` after migrations/restores.
- [ ] Do not deploy with demo credentials/data to a shared environment.

### Reverse proxy notes

- The app trusts `X-Forwarded-For` for rate-limit keys and audit IP. Only accept that header from a trusted proxy; direct internet access can spoof it.
- `Origin`, when present, must equal `Host`. Keep the proxy from rewriting these inconsistently.
- TLS termination at the proxy is fine; the app does not force HTTP→HTTPS itself.
- `X-Frame-Options: DENY`, CSP, nosniff, HSTS and a restrictive permissions policy are set in `next.config.ts`.

## Scaling limits

| Dimension | This delivery |
| --- | --- |
| App instances | 1 documented; PostgreSQL can serve several, but rate limits/sessions are in-process and financial writes serialise |
| Concurrent writers | Serialised by a transaction-scoped advisory lock; fine for interactive ops, not bulk parallel ingestion |
| Max import | 5 MB / 5,000 rows |
| Max invoice lines | 50 |
| Amount cap | 10^15 minor units |
| Sessions | 7-day expiry; no automatic purge job |
| Audit verification | O(events) per request; suitable for small/medium histories |
| Reports | Current balances; not historical as-of AR snapshots |

### PostgreSQL operating notes

1. The schema uses `BIGINT` minor units, partial unique indexes, CHECK constraints and PL/pgSQL triggers; do not weaken them to make a data fix easier.
2. Financial writes take `pg_advisory_xact_lock(910001)` for the duration of the transaction. Long-running manual transactions can block all financial writes; keep ad-hoc SQL short and read-only where possible.
3. `db:reset` drops the `public` schema only. Use a dedicated database per environment.
4. Migrations run under advisory lock `910002`; concurrent deploys apply each migration once.
5. `pg` int8 values are parsed to JavaScript numbers, which is safe under the documented 10^15 amount cap. Do not raise the cap without revisiting this parser.
6. The portable development cluster in this workspace uses `fsync=off`, `synchronous_commit=off` and `full_page_writes=off` to keep local test/benchmark runs fast. **Never use these settings in production**; they trade crash durability for speed.

## CI suggestion

```yaml
# pseudo-pipeline with a PostgreSQL service on port 55432
npm ci
npm run db:create
npm run db:migrate
npm run db:seed
npm run typecheck
npm test
npm run db:verify
npm run build
npx playwright install --with-deps chromium
npm run test:e2e
```

A GitHub Actions workflow is provided at `.github/workflows/ci.yml` (PostgreSQL service, typecheck, unit/API tests, build, invariant verification, Chromium E2E). It was not executed in this local environment; the commands above are the verified gate.

## Troubleshooting

| Symptom | Cause / action |
| --- | --- |
| `ECONNREFUSED` | PostgreSQL is not running or `DATABASE_URL` has the wrong host/port |
| `password authentication failed` | Check role/password in `DATABASE_URL`; local portable clusters may use trust auth |
| `database "ledger" does not exist` | Run `npm run db:create` or `createdb` |
| Financial requests hang | Another session holds the advisory write lock or a long transaction; inspect `pg_stat_activity` and `pg_locks` |
| Build worker runs out of memory on a small host | `npm run build` uses one worker and a 1 GB heap by default; raise `LEDGER_BUILD_HEAP_MB` / `NEXT_BUILD_CPUS` if the host has headroom |
| Migration fails | It runs transactionally and rolls back; read the PostgreSQL error, fix the migration, re-run |
| Login succeeds but cookie not stored | Production cookie is `Secure`; use HTTPS or localhost |
| Reset refuses to run | `NODE_ENV=production`; set `LEDGER_ALLOW_DB_RESET=1` only in a controlled environment |
| Webhook 503 | Organization signing secret missing |
| Outbox backlog grows | Dispatcher not scheduled; run script/endpoint |
| 429 on login | In-memory rate limit (10/IP/5 min, 8/email/5 min); intentional |
| Report totals differ from expectations | Check the definition section and UTC inclusive date boundaries |
| Reconciliation shows no candidates | Payment must be non-reversed, same currency, within ±60 days, with remaining reconcilable amount; use manual search/record-as-payment |
| Repeated `POST /api/runner/*` lines in the dev log, `eval() is not supported` and a hydration warning about `rtl-enabled` | Not Ledger traffic: an embedded preview/browser extension injects a runner poller into localhost pages (it also adds classes to `<html>`). Ledger has no runner API. In development `/api/runner/claim` is long-polled (held ~20s, then `204`) so the log stays quiet instead of flooding; heartbeats answer immediately. Close that tab or disable the extension for localhost to stop the polls entirely — a clean browser profile makes none of these calls. Production returns `404`. Dev CSP allows `unsafe-eval` (React dev tooling only; production stays strict), and `<html suppressHydrationWarning>` absorbs extension-added attributes |
| Dev server starts then stops by itself | On low-memory hosts the dev heap can exhaust the commit limit and be killed. `npm run dev` now runs through `scripts/dev.mjs` with a bounded 1 GB heap (override `LEDGER_DEV_HEAP_MB`) and forwards termination signals; arguments still pass through (`npm run dev -- -p 3001`). First compile of a route can also take a minute on a slow filesystem — wait for `Compiled` before judging startup |

## Incident runbook (short)

1. Preserve logs, a PostgreSQL dump and an audit export.
2. Stop writes (stop the app) before any manual database intervention.
3. Run `/api/health`, `npm run db:verify`, and audit-chain verification.
4. Never edit posted journals; use reversal/adjustment flows.
5. Restore from backup if integrity is compromised; document the data-loss window.
6. Rotate webhook/internal tokens and revoke sessions (remove rows / change user password hash) if credential compromise is suspected.
7. Record the incident and remediation in the audit trail after recovery.
