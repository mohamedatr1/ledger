# Ledger — Work Summary, Steps and Procedures

This file is a chronological account of what was done, why, and how to reproduce/verify it. The deeper engineering rationale is in [FINAL-REPORT.md](docs/FINAL-REPORT.md); this summary is the working record.

## 1. What was delivered

A complete, runnable financial operations platform called **Ledger**:

- Multi-organization access control and tenant isolation.
- Customers, invoices, credit adjustments and reversals.
- Payments, allocations, refunds, payment and allocation reversals.
- An append-only double-entry ledger with database-enforced balance and immutability.
- CSV bank statement import with mapping, preview, validation, duplicate detection and confirmation.
- Explainable reconciliation with scoring, split suggestions, mandatory human confirmation by default, undo and opt-in auto-match.
- Exception/review workflow with ownership and history.
- Real reporting, trial balance, customer statements, audit history and settings.
- Responsive, polished operations UI with all twelve requested areas.
- PostgreSQL 16 schema, migration runner, pool and serialised financial transactions.
- Portfolio-ready demo workspace (24 Northwind customers / 28 invoices / 26 payments; 25/29/27 across both tenants) plus a demo guide and refreshed screenshots.
- 82 automated tests (domain, DB, API, permissions, tenancy, failure, concurrency) and 7 Playwright browser journeys, all run against PostgreSQL.
- Documentation: README, product definition, architecture, 9 ADRs, API, imports, security threat model/review, operations, testing, demo guide, final report, this summary.

Explicitly **not** delivered/claimed: live bank/provider integration, multi-currency, period close, MFA/password reset, HA/multi-node PostgreSQL, Docker/Kubernetes, certified accounting. Those are documented limits.

## 2. Discovery and environment

- Workspace `D:\Ledger` was empty (greenfield).
- Available: Node.js 24.14.1, npm 11.11.0, Python 3.10, git 2.53, network access.
- No Docker; not needed.
- Playwright 1.65.1 and Chromium available.
- Original build used Next.js 16 App Router + TypeScript + SQLite (WAL) + custom CSS to establish the product and invariants. The final delivery migrated the database to PostgreSQL 16.
- PostgreSQL: the pre-installed Windows service was incomplete and would not start, so a portable PostgreSQL 16.9 cluster was initialised under `.pg/` with trust auth and databases `ledger`, `ledger_test`, `ledger_e2e`, `ledger_bench`. Another local PostgreSQL instance later occupied port 5433 (and 5434 was also taken), so the cluster now runs on port **55432**. `.pg/` is gitignored and not part of the deliverable.

## 3. Step-by-step procedures

### Phase 1 — Product analysis

1. Read the assignment, extracted domains and non-negotiable constraints (exact money, immutable posted ledger, idempotent ingestion, tenant isolation, explainable reconciliation, auditable history).
2. Defined non-goals to avoid fake integrations and surface area: no live bank, no card data, no multi-currency.
3. Chose a single functional currency per organization and rejected foreign amounts, rather than implementing unsafe FX.
4. Chose to separate **statement transactions** (bank evidence) from **payments** (recorded receipts), so reconciliation is two-sided and not circular.
5. Defined derived invoice/payment states rather than stale stored flags.
6. Wrote `docs/PRODUCT.md` with personas, workflows, status transitions, role matrix, definitions and assumptions.

### Phase 2 — Architecture and decisions

1. Selected a modular monolith: Next.js UI/API + domain services. The initial database was SQLite; it was replaced by PostgreSQL in Phase 11.
2. Defined the database as the final authority for accounting/tenant invariants using CHECKs, partial unique indexes and triggers.
3. Chose integer minor units with explicit currency exponents.
4. Chose start-of-session authentication with scrypt, hashed session tokens and a session-bound CSRF token (no external identity provider).
5. Chose explainable scoring with human confirmation and an opt-in conservative auto-match policy.
6. Recorded the architecture decisions in `docs/ADR/`: SQLite/monolith (0001, later superseded on the database choice), money/currency, append-only ledger, auth, reconciliation, imports, Next.js, audit/outbox, and PostgreSQL adoption (0009).
7. Planned the build in vertical slices: foundation → domain → imports/recon → API → UI → verification → hardening → docs.

### Phase 3 — Foundation

1. Created `package.json`, `tsconfig.json` (strict), `next.config.ts` (security headers, `serverExternalPackages`), Tailwind/PostCSS, `.gitignore`, `.env.example`.
2. Installed dependencies and verified the first database driver.
3. Implemented the initial `src/db/index.ts` with WAL, foreign keys, migration runner and immediate transactions (rewritten for PostgreSQL in Phase 11).
4. Wrote the initial schema (later translated to PostgreSQL): 26 application tables plus `schema_migrations`, views, indexes and triggers covering identity/organizations, customers, accounts, invoices/lines/adjustments, payments/allocations/refunds, imports/rows/statement transactions, reconciliations, exceptions, audit, outbox, webhooks and sequences.
5. Implemented core libraries: exact money, IDs, errors, logger, password hashing, RBAC/capabilities, CSV parser, statement amount/date parsing, formatting, params.

### Phase 4 — Domain services

1. Organizations: chart of accounts seed, sequences, settings, memberships, owner-role protections, webhook secret rotation.
2. Ledger: balanced posting, reversal, trial balance, traceability; posting requires `ledger:post`.
3. Customers: CRUD/archive guard, aggregated list balances (later optimized with CTEs), statements.
4. Invoices: create/issue/cancel, tax, immutable issued amounts, adjustments and adjustment reversal, derived display status including `credited`.
5. Payments: idempotent recording, external dedupe, allocation, allocation reversal, refund, payment reversal, status recomputation, reconciliation/refund guards.
6. Imports: upload validation, delimiter/header detection, mapping/remap, row parsing/validation, fingerprints, preview, confirm/skip-invalid, duplicate reporting, cancelled-file retry, exceptions.
7. Reconciliation: candidate generation/scoring/reasons, split suggestions, exact-sum confirmation, duplicate acknowledgement, reject, undo, statement-as-payment, opt-in auto-match, summary/list.
8. Exceptions: create/list/detail/comments/transitions/assignee clearing.
9. Reports: dashboard, collections, aging, overdue, reconciliation quality, unapplied cash, monthly activity, trial balance, customer balances.
10. Audit and outbox: atomic hash-chained events, per-org verification, idempotent dispatch.

### Phase 5 — HTTP API

1. Implemented `withAuth`/`withPublic` wrappers: session, origin, CSRF, capability, JSON limits, error mapping, request IDs, rate limits.
2. Added all routes under `src/app/api/v1`: auth/session, organizations, customers, invoices/actions, payments/actions, allocation reversal, imports/actions, reconciliation actions, exceptions, reports, audit/verify, settings/webhook-secret, members.
3. Added health, internal outbox, signed provider webhook with per-organization secret and org+event replay key.
4. Zod schemas for every mutating payload; money strings parsed to integer minor units.
5. API tests call real route handlers with real cookies and CSRF tokens.

### Phase 6 — UI

1. Built the design system in `globals.css`: warm paper, dark green rail, serif headings, tabular numbers, semantic badges, dense tables, focus states, print and responsive rules.
2. Root/login layout; authenticated shell with skip link, navigation by capability, org switcher, sign-out.
3. Reusable components: money, status badges, stats, panels, tabs, pagination, SVG bar chart/bar list, empty states, API form, action buttons, prompt actions, copy/print.
4. Pages: Overview; Organizations; Customers list/new/detail/edit; Accounts; Invoices list/new/detail; Payments list/new/detail; Imports list/new/detail; Reconciliation workbench; Exceptions list/new/detail; Reports (9 report types); Audit; Settings.
5. Custom client components: invoice builder, import upload/mapping, reconciliation candidate panel (manual/split/duplicate), allocation forms, login, settings, org switch.
6. All financial tables and metrics are server-rendered from the database. No static/mock data.
7. Added loading skeleton, error boundary, not-found, access refusals and empty states.

### Phase 7 — Demo data and operations

1. Seeded Northwind Studio (customers, invoices across aging buckets, payments, adjustments, cancellation, statement import with matched/unmatched/duplicate rows, exceptions) and Harbor Logistics (separate tenant).
2. Demo users: Ada owner, Marcus controller, Priya analyst, Tom viewer, Sofia owner of Harbor. Password `ledger-demo-2026`.
3. Added scripts: migrate, reset, seed, verify-ledger (15 checks), bench, dispatch-outbox, concurrent allocation worker.
4. Added health endpoint and structured logs.
5. README/OPERATIONS setup, backup, deployment and troubleshooting.

### Phase 8 — Testing and verification

Created database-backed tests, then discovered and fixed issues (see §5). Final results:

| Verification | Result |
| --- | --- |
| TypeScript strict | clean |
| Vitest | 11 files, 82 tests passed (PostgreSQL) |
| Playwright Chromium | 7 journeys passed |
| Production build | success |
| Financial/audit verify | 15/15 checks |
| npm audit prod | 0 vulnerabilities |
| Benchmark | completed (PostgreSQL, 20 MB dataset) |

Full evidence: `docs/evidence/` and `docs/TESTING.md`.

### Phase 9 — Independent review and hardening

Two read-only subagent reviews (code/architecture and security) inspected the implementation. Real findings were fixed. The most consequential:

- **Webhook tenant binding:** moved from a global secret to per-organization random secrets, signed `timestamp.slug.body`, required signed provider, replay key `(org,eventId)`.
- **Audit integrity:** recursive key-sorted canonicalisation (nested metadata was previously omitted), included IP, switched SHA-256 chain to HMAC-SHA256 with `LEDGER_AUDIT_KEY`.
- **Credit adjustments:** added reversal service/journal/UI/trigger; cancellation now counts only active adjustments.
- **Privilege:** only owners can grant/change/remove owners; last-owner guards.
- **Role consistency:** added `ledger:post`; removed analyst invoice write; gated trial balance/chart of accounts/audit blocks by capability.
- **Refunds:** blocked while a payment has a confirmed reconciliation.
- **Currency correctness in forms:** replaced `minor/100` with currency-aware minor-to-decimal strings (JPY/KWD).
- **Reconciliation UX:** split confirmations can acknowledge duplicates; canonical `txn` URL preserves the reviewed transaction after refresh.
- **Import retry:** cancelled/failed uploads of the same bytes can be safely reused; remap audit records the new mapping.
- **Exception assignee:** empty selection clears the assignee safely.
- **Demo exposure:** demo credential hint hidden in production builds; production seed refused unless explicitly allowed.
- **Rate limiting:** trusted-proxy opt-in, global login throttle, hashed email key.
- **Error/health leakage:** removed SQL constraint details; minimal public health with token-gated detail.
- **Body limits:** streaming 2 MB JSON cap (multipart proxy limit documented).

Residual risks are listed in `docs/SECURITY.md` and `docs/FINAL-REPORT.md` §12.

### Phase 10 — Documentation

Produced README, PRODUCT, ARCHITECTURE, 9 ADRs, API, IMPORTS, SECURITY, OPERATIONS, TESTING, FINAL-REPORT and this SUMMARY. Added final screenshots under `docs/screens/` and command outputs under `docs/evidence/`.

### Phase 11 — PostgreSQL migration

The delivery requirement changed to "make the database be PostgreSQL". The migration was done in place, preserving the service API and financial invariants:

1. Installed PostgreSQL 16.9 as a portable cluster (the pre-installed service was incomplete), created four databases, replaced `better-sqlite3` with `pg`, and updated environment/config.
2. Rewrote `src/db/migrations/0001_init.sql`: `BIGINT` money, `BIGSERIAL` audit/outbox ordering, partial unique indexes, views, and 25 PL/pgSQL trigger functions (30 triggers) for balance, immutability, capacity, tenant and reconciliation rules.
3. Rewrote `src/db/index.ts` around a `Pool`: async `prepare/get/all/run` facade with `?`→`$n` conversion, transactional migrations under advisory lock, lazy `ensureMigrations()`, `DROP SCHEMA public CASCADE` reset, and `AsyncLocalStorage`-based nested savepoints.
4. Replaced SQLite's `BEGIN IMMEDIATE` safety model with `BEGIN` + `pg_advisory_xact_lock(910001)`; concurrent service calls on one connection use savepoints.
5. Converted every service, route handler, page, script and test to async/await. Fixed SQL dialect differences (`julianday`, `json_group_array`, `rowid`, ambiguous `value` alias, `max(integer,double)`, `?::text IS NULL`).
6. Fixed correctness issues exposed by real PostgreSQL: a timestamp alias causing an FK failure in seeding, unawaited bullet inserts in journal/import/reconciliation loops, `int8`/numeric parsing, audit trigger recreation between tests, and PostgreSQL duplicate-key error assertions.
7. Added `scripts/create-databases.ts` and `db:create`; parameterised test/E2E database URLs; changed test isolation from file-per-test to `ledger_test` + `TRUNCATE ... RESTART IDENTITY CASCADE`.
8. Re-ran the full suite against PostgreSQL: migrations, seed, 15/15 verify, 71/71 Vitest, production build, 7/7 Playwright, and the benchmark. Updated all docs and evidence from SQLite to PostgreSQL.

### Phase 12 — Final documentation pass

Updated README, ARCHITECTURE, OPERATIONS, TESTING, SECURITY, API, FINAL-REPORT, SUMMARY and ADRs; marked ADR 0001's database choice superseded and added ADR 0009; refreshed `docs/evidence/` from the PostgreSQL runs.

### Phase 13 — Portfolio demo data and media

1. Added `src/db/showcase.ts`, invoked by `seedDemoData`, creating 16 showcase customers, 16 invoices across paid/partial/overdue/draft states and aging buckets, 16 payments plus a reversed duplicate receipt, a second reserve-account statement import with matched/unmatched/duplicate rows, and four additional review exceptions with comments and status history.
2. Expanded the seeded Northwind workspace to 24 customers / 28 invoices / 26 payments (25 / 29 / 27 including Harbor Logistics), 2 imports, 30 statement transactions and 10 exceptions, all through normal services so journals, audit and outbox stay consistent.
3. Added `docs/DEMO-GUIDE.md`, `demo-data/statement-demo.csv` and refreshed 12 screenshots under `docs/screens/` for portfolio videos and photos.
4. Re-ran seed, `db:verify` (15/15), typecheck, 71 Vitest tests and 7 Playwright journeys on the final dataset.

### Phase 14 — Local PostgreSQL port recovery

Another local PostgreSQL instance took port 5433 after a reboot. The existing `.pg` cluster was restarted on free port 55432, its data recovered cleanly, and defaults in the app, scripts, tests, Playwright and docs were updated to 55432. CI keeps its own isolated PostgreSQL service on 5433. Login was re-verified against the migrated database.

### Phase 15 — Runner-probe 404 flood diagnosed

The dev log filled with `POST /api/runner/claim`, `/api/runner/operations/claim`, `/api/runner/lifecycle/claim` and `/api/runner/heartbeat` 404s although the user did nothing. Ledger contains no runner code: a clean browser profile on a fresh port produced zero such requests, while an already-open tab with injected tooling (also the source of the `rtl-enabled` hydration warning) polled them continuously. Added a development-only shim at `src/app/api/runner/[...path]` returning `204 No Content` for those probes (production stays `404`), documented it in OPERATIONS, regenerated screenshots, and published the repository.

### Phase 17 — Dev-server log flood and abrupt-stop hardening

With the instant-204 shim the injected poller recursed almost immediately, flooding the dev log with 204s (and the page appeared to restart repeatedly), on top of dev-only `eval()` CSP noise and the extension’s `rtl-enabled` hydration mismatch. Fixes: claim endpoints now use long-poll semantics in development (held ~20s before `204`; heartbeats immediate; production still instant `404`), CSP allows `unsafe-eval` only outside production, `<html>` carries `suppressHydrationWarning` for extension-added attributes, and `npm run dev` runs through `scripts/dev.mjs` with a bounded 1 GB heap (configurable) and signal forwarding so the process is not OOM-killed on low-memory hosts. Verified on an isolated port with a clean browser: login works with zero console errors/warnings, claim holds ~20s, heartbeat is instant, production stays strict.

### Phase 16 — Security review findings addressed

1. **Reconciliation origin spoofing (fixed):** removed `origin` from `reconcileSchema` and from the public `confirmReconciliation` signature. Origin is now internal — `"manual"` for the API/UI path, `"auto"` only from the internal `autoReconcile` path (private `confirmReconciliationWithOrigin`) — and is recorded in the attempt and audit metadata.
2. **Automatic-reconciliation coverage (expanded to 19 reconciliation tests):** positive exact-match auto-confirmation asserting `origin = auto`, plus negative cases for below-minimum score, ambiguous candidates (margin < 10), duplicate suspicion, reference mismatch, and out-of-tolerance dates. “Exact reference” is now defined narrowly (statement reference field equals payment reference/external id); a reference occurring only in the description scores as evidence but is no longer exact, so it cannot auto-match.
3. **Confirmation score fidelity (fixed):** confirmation scoring previously used the payment’s original amount with refunds/reconciliations zeroed. It now uses the still-available balance (amount − refunds − confirmed reconciliations) and the payment’s real method/source/external id, so the recorded score equals the candidate score shown to the user. Regression-tested with a partly reconciled payment.
4. **Currency validation (fixed):** added DZD (Algerian Dinar, 2dp) to `CURRENCIES` and enforced the supported list in the organization-creation service (and API schema), not just by format or frontend. Unsupported codes are rejected with the supported list; DZD organizations create and operate normally.
5. Added the required product-limitation disclosures (bank CSV-only, HMAC provider adapter, single currency/no FX, single PostgreSQL primary/no HA, no MFA/SSO/password reset, tamper-evident-not-immutable audit, no independent penetration test/certification, no period close/tax compliance) as a table in FINAL-REPORT §12, updated the report date to 2026-12-14, and recorded GitHub Actions CI status (run #2, `dc2e0f1`, passing).

## 4. Key engineering decisions (summary)

| Decision | Why |
| --- | --- |
| PostgreSQL + serialised transactions | Real ACID/constraints/triggers with a managed-server path; advisory lock preserves single-writer correctness. |
| DB triggers for invariants | Lasting protection independent of future application code. |
| Integer minor units, one currency | Exactness and no silent FX; explicit rejection is safer than guessing. |
| Append-only journals + reversals | Auditability and truth preservation. |
| Statement transactions â‰  payments | Avoids circular reconciliation/double counting. |
| Scored candidates + human confirm | A score is evidence, not proof. |
| CSV-only bank integration | No credentials/live provider available; honest sandbox boundary. |
| Next.js full stack + services | One typed deployment; testable HTTP layer; no duplicated business logic. |

## 5. Problems found and fixed during the build

| Problem | Fix |
| --- | --- |
| Migration runner and migration both created `schema_migrations` | Removed duplicate creation from the SQL file. |
| Reversal trigger compared `reversal_of` to the wrong column | Corrected to the original journal id. |
| Unique `(payment,invoice)` active allocation blocked legitimate further partial allocations | Replaced with a non-unique index; capacity triggers still enforce limits. |
| Refund status incorrectly became `refunded` after a partial refund | Compare refunded amount to full payment amount. |
| Server pages passed callback props to client components (React error 441) | ApiForm accepts a string template (`{id}`), no function prop. |
| Stale production build served old JS/CSS chunks (MIME/500) | Rebuilt and restarted cleanly; documented as an ops symptom. |
| Playwright strict-mode/case issues (`Preview ready` CSS-capitalised, multiple “Paid”) | Tightened locators; this exposed real UI wording, not app bugs. |
| Audit hash did not cover nested metadata | Recursive canonicalisation + HMAC key. |
| Webhook signature could be replayed across tenants | Per-org secret + slug-signed body + org-scoped event uniqueness. |
| Credit adjustment could never be reversed | Full reversal flow, trigger and UI. |
| 2-decimal assumption in allocation/reconciliation inputs | Currency-aware decimal string helper. |
| Analyst role could post journals | `ledger:post` capability; analyst invoice write removed; ledger data gated. |
| Viewer saw trial balance/audit activity/account list | Capability-gated queries and panels. |
| Cancelled import blocked retry forever | Reuse cancelled/failed import safely. |
| Demo credentials visible in production | Hidden in production UI; seed guard. |
| Health/error leaked internals | Minimal public health; generic errors; token-gated detail. |
| PostgreSQL migration: tsx rejected top-level await in CJS scripts | Wrapped script bodies in `async function main()` with explicit error exits. |
| PostgreSQL migration: seed hit "savepoint does not exist" | Removed concurrent `Promise.all` writes and awaited every statement inside the transaction. |
| PostgreSQL migration: FK failure while seeding exceptions | Bound seeding queries to the transaction's `Db` instead of a separate pool client. |
| PostgreSQL migration: `column reference "value" is ambiguous` | Qualified the upsert target (`sequences.value + 1`). |
| PostgreSQL migration: unawaited inserts could interleave on one client | Converted `forEach` and bullet inserts to awaited `for` loops; removed pg's concurrent-query warning. |
| PostgreSQL migration: SQLite `rowid` in audit tamper test | Switched to `audit_events.seq` (`BIGSERIAL`). |
| PostgreSQL migration: trigger dropped in audit test changed later tests | Recreated the trigger in `afterEach`. |

## 6. How to reproduce (exact procedure)

```powershell
cd D:\Ledger
npm install
Copy-Item .env.example .env.local        # set DATABASE_URL and the two secrets
npm run db:create
npm run db:migrate
npm run db:seed
npm run typecheck
npx vitest run
npm run build
npm run db:verify
npx playwright test
npm run bench
npm audit --omit=dev
npm run dev                              # http://localhost:3000
```

Sign in as `ada@northwind.test` / `ledger-demo-2026`.

E2E note: `npx playwright test` starts its own build/server on port 3100 and resets and seeds `ledger_e2e`; it does not touch the development database. `npm run bench` resets `ledger_bench`; `npm test` truncates `ledger_test`. Do not point those URLs at a database whose data you need.

## 7. Where to look first

1. `src/db/migrations/0001_init.sql` — the integrity model.
2. `src/server/ledger.ts`, `invoices.ts`, `payments.ts` — financial workflows.
3. `src/server/reconciliation.ts` — scoring/confirmation logic.
4. `src/server/imports.ts` + `src/lib/csv.ts` + `src/lib/statementParsing.ts` — import pipeline.
5. `tests/` — executable specification, including the concurrency process test.
6. `src/app/(app)` — the working UI.
7. `docs/SECURITY.md` and `docs/OPERATIONS.md` before any real deployment.

## 8. Current status and next steps

**Works now:** clean create/migrate/seed, all core workflows end to end on PostgreSQL, production build, tests, demo UI, reports, audit, import/reconciliation.

**Recommended next steps for a real deployment:**
1. Add period close/lock and an audit export/anchor.
2. Add MFA/SSO, password reset/self-service rotation, invite tokens.
3. Harden PostgreSQL operations: managed instance with TLS, off-host backups and restore drills, pooled connection limits, monitoring; replace the global advisory lock with row-level locking only if write throughput becomes a constraint.
4. Add a managed secret store, external rate limiting/WAF, off-host backups, monitoring/alerting.
5. Replace the local provider adapter with an explicitly authorized live integration (never storing card data).
6. Add CSV/PDF exports, statement exclusion actions, and an import "header/duplicate override" review flow.
7. Obtain an independent accounting review and a security assessment before handling real money.

The assignment's functional acceptance areas are implemented and verified; the product is deliberately documented as demonstration-grade rather than production-certified.

