# Ledger

**Financial operations and payment reconciliation for teams still closing the month in spreadsheets.**

Ledger is a working, multi-tenant operations platform: customers, invoices, exact-money payments, a double-entry ledger with immutable posted journals, CSV bank-statement imports, explainable reconciliation, exception review, reports, and a hash-chained audit trail. It is a demonstration system, not a certified accounting package and not connected to a live bank or payment provider.

![Ledger overview](docs/screens/overview.png)

## What is implemented

- **Organizations & access** — multiple tenants, five roles, server-side capability checks, one active organization per session, strict `org_id` scoping, organization-scoped audit history.
- **Customers** — profiles, search/filter/sort/pagination, balances, unapplied funds, account statements, archive guard when money is outstanding.
- **Invoices** — draft → issued → cancelled, immutable issued amounts, tax, partial payments, derived open/partially paid/overdue/paid states, credit adjustments, cancellation with journal reversal.
- **Payments** — manual entry, provider webhook ingestion, statement-derived payments, references, external ids, idempotency keys, allocations, unapplied credits, refunds from unapplied funds, reversal with compensating journals.
- **Double-entry ledger** — seeded chart of accounts, balanced journal posting enforced in the database, append-only posted journals and lines, reversal entries, traceability from every business event.
- **Imports** — UTF-8 CSV, delimiter/header detection, column mapping and remapping, per-row validation, preview, duplicate detection by checksum and transaction fingerprint, explicit confirmation, result reporting, reconciliation eligibility.
- **Reconciliation** — scored candidates with reasons, date tolerance, partial/split suggestions, duplicate warning, mandatory human confirmation by default, optional conservative auto-match policy, single confirmed reconciliation per statement transaction, undo with history.
- **Exceptions** — unmatched/ambiguous/duplicate/validation/overpayment/underpayment/reversal/suspicious types, ownership, status transitions, comments and resolution notes.
- **Reports** — collections, AR aging, overdue, reconciliation quality, unapplied cash, monthly activity, trial balance, customer balances, customer statements. All computed from persisted records.
- **Audit & outbox** — append-only SHA-256-linked audit events written in the same transaction as the change; transactional outbox with idempotent local delivery.
- **UI** — responsive operations console with dense tables, explicit empty/loading/error states, keyboard skip link, focus styles, print styles and confirmation for sensitive actions.

## Stack

- Next.js 16 (App Router, React 19, TypeScript strict)
- **PostgreSQL 16+** with `pg` connection pooling, hand-written SQL migrations (BIGINT minor units, CHECK constraints, partial indexes, PL/pgSQL triggers and views)
- Zod request validation
- Salted scrypt passwords, hashed session tokens, CSRF binding
- Vitest for domain/API/invariant/concurrency tests, Playwright for end-to-end journeys
- No Docker or cloud application services required; PostgreSQL is the only external runtime dependency

## Quick start

Requirements: **Node.js 22+** (verified on Node 24), npm, and a reachable **PostgreSQL 16+** server.

```bash
npm install
cp .env.example .env.local        # Windows: copy .env.example .env.local
# Set DATABASE_URL and replace the two development secrets in .env.local.
npm run db:create                 # creates ledger, ledger_test, ledger_e2e, ledger_bench
npm run db:migrate
npm run db:seed
npm run dev
```

Open http://localhost:3000.

The example connection string targets a local PostgreSQL on **port 55432** because this workspace uses a portable PostgreSQL 16.9 cluster (the pre-installed service was incomplete, and other local PostgreSQL instances now occupy ports 5433/5434). If the cluster is stopped after a reboot, start it with:

```powershell
& 'D:\Ledger\.pg\pgsql\bin\pg_ctl.exe' start -D 'D:\Ledger\.pg\data' -l 'D:\Ledger\.pg\pg.log' -o '"-p 55432"'
```

On a standard installation using port 5432, change `DATABASE_URL` and set `TEST_DATABASE_URL`, `E2E_DATABASE_URL`, and `BENCH_DATABASE_URL` to matching sibling databases before running the test suites.

### Demo accounts

All demo users use password **`ledger-demo-2026`**.

| Email | Organization | Role |
| --- | --- | --- |
| `ada@northwind.test` | Northwind Studio | Owner |
| `marcus@northwind.test` | Northwind Studio | Controller |
| `priya@northwind.test` | Northwind Studio | Analyst |
| `tom@northwind.test` | Northwind Studio | Viewer |
| `sofia@harbor.test` | Harbor Logistics (separate tenant) | Owner |

Demo data is clearly synthetic: fictional companies, `.test` email addresses, no real bank details. The seeded workspace sets `LEDGER_DEMO_MODE=true` so the UI displays a **Demo data** badge; the example configuration leaves it off.

The seeded workspace (two organizations) contains 25 customers, 29 invoices, 27 payments, 2 confirmed bank-statement imports with 30 statement transactions, and 10 exceptions with review history. The Northwind workspace alone has 24 customers, 28 invoices, 26 payments and the 135-event audit chain; Harbor Logistics is the separate tenant. See [docs/DEMO-GUIDE.md](docs/DEMO-GUIDE.md) for demo accounts, a suggested video/screenshot tour, and `demo-data/statement-demo.csv` for a live import demo.

## Verify it

```bash
npm run typecheck          # strict TypeScript
npm test                   # domain, API, tenant, import, reconciliation, audit, failure, concurrency
npm run build              # production build
npm run db:verify          # financial invariant + audit-chain checks
npm run test:e2e           # Playwright journeys (starts its own server and e2e database)
npm run bench              # reproducible PostgreSQL performance dataset
```

`npm run test:e2e` rebuilds the app, resets and migrates `ledger_e2e`, seeds it, starts production mode on port 3100 and runs Chromium journeys. It does **not** touch the development database. A GitHub Actions workflow at `.github/workflows/ci.yml` provisions PostgreSQL and runs the same gates (not executed in this local environment).

Measured final state: 82/82 Vitest tests, 7/7 Playwright journeys, 15/15 database checks, clean production build, GitHub Actions `ci` passing. See [docs/TESTING.md](docs/TESTING.md) and `docs/evidence/` for command output.

## Repository layout

```
src/app/                  routes, layouts, pages, API handlers
src/components/           design-system and interactive UI
src/db/                   PostgreSQL pool, migrations, demo seed
src/lib/                  money, CSV/date parsing, RBAC, format, errors, ids
src/server/               domain services, ledger posting, reconciliation engine, reports
scripts/                  create/migrate/reset/seed/verify/bench/outbox/concurrency worker
tests/                    Vitest suites and Playwright journeys
docs/                     architecture, ADRs, API, security, operations, testing, report
```

## Documentation

- [Product definition and scope](docs/PRODUCT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Architecture decision records](docs/ADR/)
- [API reference](docs/API.md)
- [Import format and reconciliation rules](docs/IMPORTS.md)
- [Security model, threat model and review](docs/SECURITY.md)
- [Operations, backup and deployment](docs/OPERATIONS.md)
- [Testing strategy and executed results](docs/TESTING.md)
- [Portfolio demo guide](docs/DEMO-GUIDE.md)
- [Final engineering report](docs/FINAL-REPORT.md)
- [Work summary and procedures](SUMMARY.md)

## Important limits

- **Single functional currency per organization** (supported list enforced server-side, including DZD). Foreign-currency documents are rejected, never converted. No FX gain/loss model. Full limitation disclosures (bank, provider, currency/FX, HA, MFA/SSO, audit, security review, accounting) are tabulated in [FINAL-REPORT §12](docs/FINAL-REPORT.md).
- **PostgreSQL is the only database.** Financial writes are serialised with a transaction-scoped advisory lock; the design targets one application instance. No HA, read-replica or multi-primary claim. In-memory rate limits and sessions remain per process.
- **No live payment/bank integration.** The provider webhook is a documented HMAC adapter; the bank integration is CSV upload. No credentials or card data are stored.
- **Reconciliation is operational**, not an accounting entry. It records a bank-statement-to-payment assertion with evidence and can be undone.
- **Not production-ready without hardening**: password reset, 2FA, managed secrets, off-host backups, external rate limiting/monitoring, and an independent accounting review are out of scope.
- Reports use **inclusive UTC calendar dates**; organization timezone is informational.

## License / use

Private engineering deliverable. Demo data is fictional. Do not enter real card numbers or bank credentials.
