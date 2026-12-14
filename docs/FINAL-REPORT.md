# Ledger — Final Engineering Report

Date: 2026-12-14
Deliverable: a working, multi-tenant financial operations and reconciliation platform running on PostgreSQL, built and verified locally.

> **Status:** demonstration-grade engineering deliverable. The core financial workflows run end to end and are covered by automated tests. It is **not** certified accounting software and **not** production-ready without the hardening listed in §12.

## 1. Executive summary

Ledger is a modular monolith: Next.js 16 for the operational UI and versioned HTTP API, a domain service layer in TypeScript, and **PostgreSQL 16** with database triggers enforcing accounting and tenant invariants. Money is stored as `BIGINT` minor units with explicit currency precision; each organization has one functional currency and foreign documents are rejected rather than converted.

The product covers the assignment's major domains: organization/role access, customers, invoices and adjustments, payments and allocations, an append-only double-entry ledger with reversals, CSV statement import with preview/dedupe/confirmation, explainable reconciliation with human confirmation, exception workflows, real reports, a hash-chained audit log, and an operational UI for every area. Critical invariants are enforced in PostgreSQL as well as in services: posted journals and lines are immutable, journals cannot post unbalanced, allocations/refunds cannot exceed capacity, one statement transaction has at most one confirmed reconciliation, and cross-tenant relationships are rejected.

The database was migrated from the original SQLite implementation to PostgreSQL at the delivery requirement. The migration replaced the synchronous driver with an async `pg` pool, rewrote the schema and triggers in PostgreSQL SQL/PL/pgSQL, preserved the serialised-write safety model with a transaction-scoped advisory lock, and re-ran the complete verification suite against real PostgreSQL.

Verification at the final state: strict TypeScript clean; **82/82** Vitest tests passed against PostgreSQL; **7/7** Playwright browser journeys passed against a production build; GitHub Actions `ci` run #2 (commit `dc2e0f1`) passed both jobs; **15/15** database invariant and audit-chain checks passed; production build succeeded; `npm audit --omit=dev` reported no vulnerabilities; performance baselined on a 20 MB PostgreSQL dataset. Evidence and limitations are in §10–§16.

The main engineering result is not the surface area but the integrity model: exact money, transactional writes, database-level refusal of invalid financial states, explainable reconciliation rather than score-as-proof, explicit reversal instead of editing history, tenant isolation in both queries and triggers, and an audit chain written atomically with each change.

## 2. Product capabilities delivered

**Access and tenancy**
- Multiple organizations per deployment and per user.
- Owner/admin/controller/analyst/viewer capabilities, enforced server-side.
- Session authentication with scrypt passwords, hashed tokens, CSRF binding, active-org validation, login rate limits.
- Organization-specific audit history, per-organization webhook signing secret, settings and member management.
- Cross-tenant reads return 404; cross-entity database triggers reject mixed `org_id`.

**Customers and obligations**
- Customer profiles, contact/external reference, archive guard when money is outstanding.
- Search, filters, sorting, pagination, derived balances and unapplied funds.
- Invoices with draft/issue/cancel, tax, lines, due dates, partial payments, adjustments, reversal of adjustments, derived paid/credited/overdue/partially-paid states.
- Customer account statement with opening/closing balance, debit/credit rows, allocation reversal rows and unapplied funds shown separately.

**Payments and ledger**
- Manual payments, provider-webhook payments, statement-derived payments.
- References, external ids, idempotency keys, duplicates blocked.
- Allocations, partial allocations, unapplied credits, refunds from unapplied funds, allocation reversal, payment reversal.
- Chart of accounts, balanced journal posting, immutable posted entries, reversal journals, event-to-journal traceability, trial balance.
- Organization-scoped cash/customer-credit/revenue/tax postings; exact minor units; no floating point.

**Imports and reconciliation**
- UTF-8 CSV, sign/amount or debit/credit columns, header detection, mapping/remapping, date-format handling, preview, row errors, SHA-256 file dedupe, content fingerprint duplicate detection, explicit confirmation, result reporting, cancelled-import retry.
- Candidate scoring with per-reason weights, exact-sum requirement, split suggestions, duplicate acknowledgement, statement-derived payment, single confirmed match, undo history, conservative opt-in auto-match (default off).

**Review, reporting, operations**
- Exceptions with type/severity, ownership, transitions, comments and resolution notes; auto-created import/duplicate exceptions.
- Collections, aging, overdue, reconciliation quality, unapplied cash, activity, payment method mix, trial balance, customer balances and statements.
- Append-only HMAC audit chain with verification; transactional outbox with idempotent local delivery; health check; structured logs.
- Twelve functional UI areas: Overview, Organizations, Customers, Accounts (customer account statement), Invoices, Payments, Imports, Reconciliation, Exceptions, Reports, Audit, Settings.

## 3. Architecture overview

```
Browser (session + CSRF)
   â”œâ”€â”€ Server Components â”€â”€ domain services â”€â”€ PostgreSQL transaction â”€â”€ tables/views/PLpgSQL triggers
   â””â”€â”€ /api/v1 route handlers â”€â”€ same services        â”œâ”€â”€ audit hash chain
                                                       â””â”€â”€ outbox (idempotent local dispatcher)
```

- **One deployment, one PostgreSQL database.** The simplest architecture that can enforce the financial model. No microservices, queue, Docker or orchestration.
- **Services own workflows.** Route handlers and Server Components are thin; all writes accept an authenticated `ServiceActor`, check capabilities, and run in a serialised transaction.
- **Database is the final authority.** PostgreSQL triggers verify journal balance, currency, immutability, allocation/refund/adjustment capacity, single confirmed reconciliation, matched-requires-confirmed, tenant consistency and audit append-only.
- **Read models** are SQL views and explicit SQL; statuses that can be derived (paid/overdue/partially paid/credited/allocated) are not stored as mutable truth.
- **Imports create statement transactions, not payments.** This keeps reconciliation two-sided and avoids self-matching/double-counting.
- **Reconciliation never touches the ledger.** It records a bank-evidence assertion and can be undone.
- **Full detail:** [ARCHITECTURE.md](ARCHITECTURE.md).

## 4. Technology choices and rationale

| Choice | Rationale |
| --- | --- |
| Next.js 16 App Router + React 19 | One typed deployment for a serious dense UI and a versioned API; Server Components remove a redundant internal HTTP layer; route handlers remain directly testable. |
| TypeScript strict | Financial code benefits from explicit contracts; no `any` in domain paths (test casts are boundary-only). |
| PostgreSQL 16 + `pg` | Real ACID transactions, foreign keys, CHECK constraints, partial indexes, views and triggers with an explicit connection pool. Required by the delivery and a better fit for managed hosting than a local file. |
| Hand-written SQL/migrations | Full control over invariants, views, triggers and query plans; no ORM hiding balance checks. |
| `BIGINT` minor units | Exact money representation with explicit currency exponent; no floating point in storage or arithmetic. |
| Transaction-scoped advisory lock | Serialises financial writers across processes, preserving the original single-writer safety model without per-row lock ordering bugs. |
| Zod | Runtime validation at HTTP boundary independent of TypeScript. |
| Custom CSS design system | Coherent, product-specific visual language without a component-library dependency. |
| Vitest + Playwright | Fast domain/API tests with real route handlers and real PostgreSQL, plus real-browser journeys. |
| No Docker/K8s | No concrete technical justification at this scale; adds operational surface without improving the deliverable. |

## 5. Architecture decision records

| ADR | Decision |
| --- | --- |
| [0001](ADR/0001-sqlite-modular-monolith.md) | Original SQLite modular monolith; database choice superseded by ADR 0009 |
| [0002](ADR/0002-exact-money-single-currency.md) | Integer minor units; one functional currency; no silent FX |
| [0003](ADR/0003-append-only-ledger.md) | Append-only double entry, reversals, DB triggers |
| [0004](ADR/0004-session-auth.md) | First-party session auth, scrypt, CSRF binding |
| [0005](ADR/0005-explainable-reconciliation.md) | Explainable scores + human confirmation; conservative auto policy |
| [0006](ADR/0006-imports-as-statements.md) | File-based imports create statement transactions, not payments |
| [0007](ADR/0007-nextjs-fullstack.md) | Next.js full stack with services and route handlers |
| [0008](ADR/0008-audit-outbox.md) | HMAC hash-chained audit + transactional outbox |
| [0009](ADR/0009-postgresql.md) | PostgreSQL adopted; async pool, PL/pgSQL triggers, advisory-lock writes |

## 6. Database design and important invariants

Core tables (26 application tables plus `schema_migrations`): organizations, users, memberships, sessions; customers; accounts; invoices, invoice_lines, invoice_adjustments; payments, allocations, refunds; journal_entries, journal_lines; statement_imports, import_rows, statement_transactions; reconciliation_attempts/matches; exceptions/comments; audit_events; outbox_events/deliveries; webhook_events; sequences.

Views: `v_invoice_balances` (active adjustments only), `v_payment_balances`, `v_account_balances`.

Invariants enforced by the database (not just services):

1. Journal totals debit = credit; posting trigger checks line count, line sums, stored totals, non-zero value, functional currency and tenant.
2. Posted journals cannot be updated (except one-time reversal annotation) or deleted; posted lines cannot be updated/deleted.
3. Issued invoices and their lines cannot be financially edited/deleted; status transitions restricted; cancelled is terminal.
4. Allocations can only be inserted when payment/invoice/invoice currency/org match, payment is not reversed, payment capacity (including refunds) and invoice outstanding allow it. They cannot be edited/deleted, only reversed.
5. Refunds cannot exceed unapplied funds; adjustments cannot exceed outstanding; adjustments can only be reversed, not edited/deleted.
6. Payment core fields (amount, currency, source, external id, received date, customer once set) are immutable; status/notes may change.
7. At most one confirmed reconciliation per statement transaction via partial unique index; a `matched` statement requires a confirmed attempt; confirmed attempts can only be reversed once, with history retained.
8. Audit events reject UPDATE/DELETE.
9. Cross-tenant customer/invoice/payment/journal/reconciliation relationships raise `tenant_mismatch`.
10. `schema_migrations` is applied transactionally under an advisory lock; `npm run db:verify` re-checks 15 global invariants including audit chains and trial balance.

Money: `BIGINT` minor units, explicit exponents, excess precision rejected, 1e15 cap. Tax computed in basis points with half-up integer rounding.

## 7. API structure

`/api/v1` with `{data}` / `{error}` envelopes, cookie sessions, CSRF header, capability checks, Zod validation, pagination and stable error codes. Full reference: [API.md](API.md).

Groups: auth/session; organizations; customers; invoices (+issue/cancel/adjust); payments (+allocate/refund/reverse); allocations (+reverse); imports (+remap/confirm/cancel); reconciliation (+statements/confirm/reject/unreconcile/auto/record-payment); exceptions (+comments); reports; audit (+verify); settings (+webhook-secret); members; health; internal outbox; signed provider webhook.

All mutations used by the UI are real endpoints exercised by API/E2E tests. `GET /api/health` is public/minimal; detailed health requires the internal token.

## 8. Frontend architecture

- Authenticated route group `(app)` with a server layout loading the session/actor, memberships and exception badge.
- Server Components read domain services; client components only for interaction: forms, upload, candidate selection, org switch, sign-out, confirmation/prompt actions.
- Design system in `globals.css`: warm paper, dark green rail, serif headings, tabular numerals, semantic badges, dense data tables, print styles, focus-visible states, skip link, mobile CSS.
- Distinct, capability-aware UI: buttons/forms hidden without permission; server still rejects direct calls.
- No fake rows, static metrics or screenshot-substituted features. Reports/charts use persisted data; charts are server-rendered SVG.
- Empty, loading, error and access-refusal states are implemented.

## 9. Security model and findings

Full threat model, controls, findings table and residual risks: [SECURITY.md](SECURITY.md).

Highlights:
- scrypt passwords, hashed session tokens, HttpOnly/SameSite/Secure cookies; session-bound CSRF; Origin checks; rate limits; server-side capabilities; org-scoped queries and trigger backstops.
- Per-organization webhook secrets; signature over timestamp + slug + raw body; event-id replay protection; signed provider field.
- HMAC-SHA256 audit chain with recursive canonicalisation; append-only triggers; verification page/API.
- No card data/PAN/CVV; provider ids only.
- CSP, HSTS, framing/nosniff/referrer/permissions headers; React escaping; parameterised SQL; whitelisted sorts.
- JSON body streaming cap (2 MB) and 5 MB/5,000-row import limits.
- Production hides demo credentials; seeding demo users in production is refused unless explicitly allowed.

Two independent read-only reviews (architecture/code and security) were run against the original implementation. Real findings were fixed: tenant-bound webhook authentication, audit metadata hashing, irreversible credit adjustments, owner-role escalation, refund/reconciliation inconsistency, currency formatting in forms, duplicate acknowledgement on splits, assignee clearing, capability consistency, dashboard/settings leakage, cancelled-import retry, production demo exposure, reconciliation-origin spoofing via the API (`origin` removed from public input; only the internal auto-reconcile path can record `auto`), confirmation scores recomputed on the original payment amount instead of the still-available balance, and organizations creatable in unsupported currencies (service-layer validation now enforces the supported list, including DZD). The PostgreSQL migration did not add new external interfaces; the migrated implementation was re-tested but not subjected to a third independent review. Residual risks (period lock, MFA/password reset, external audit anchoring, per-process rate limiting, multipart proxy limits, identical-row dedupe conservatism) are documented, not hidden.

## 10. Test strategy and actual results

Layers: money/domain units, database integration against real PostgreSQL (`ledger_test`), API handlers with real sessions/CSRF, permission and cross-tenant tests, failure/rollback tests, a two-process concurrency test, and Chromium E2E.

**Executed at final state:**

| Command | Result | Evidence |
| --- | --- | --- |
| `npm run typecheck` | 0 errors | `docs/evidence/typecheck.txt` |
| `npx vitest run` | 11 files, **82 tests passed** (58.85s) | `docs/evidence/vitest.txt` |
| `npm run build` | success | `docs/evidence/build.txt` |
| `npm run db:verify` | **15/15 checks** | `docs/evidence/db-verify.txt` |
| `npx playwright test` | **7/7 journeys** (1.8m) | `docs/evidence/playwright.txt` |
| `npm audit --omit=dev` | 0 production vulnerabilities | `docs/evidence/npm-audit.txt` |
| `npm run bench` | completed (PostgreSQL 16.9) | `docs/evidence/bench.txt` |
| GitHub Actions `ci` #2 (`dc2e0f1`) | **verify + e2e jobs passed** (run #1 failed on an e2e `db:create` port default; fixed by deriving sibling databases from `DATABASE_URL`) | https://github.com/mohamedatr1/ledger/actions |

The eight required scenarios are mapped to concrete tests in [TESTING.md](TESTING.md). The two-process race test proves competing allocations cannot both commit against PostgreSQL. Failure tests prove a rejected allocation/import leaves no journal/audit/outbox partial state. E2E proves the real browser→server→DB journeys, not just handler calls.

Test limitations: Chromium only; API tests are in-process; no load/soak test, no formal pen test/SAST/DAST, no multi-node deployment. Not every endpoint has an E2E journey.

## 11. Performance results

Environment: Windows 11, Intel i5-8350U (8 logical cores), 7.9 GB RAM, Node 24.14.1, PostgreSQL 16.9 (portable local cluster configured with `fsync=off` for development/benchmark speed; not a production setting), x64. Dataset: 120 customers, 800 invoices, 621 payments, 500 allocations, 1,921 journals/4,042 lines, 3,000 statement transactions, 200 exceptions, 2,242 audit events; database 20 MB. Planner statistics are refreshed with `ANALYZE` after generation. Direct service calls, 25 warm iterations (3 discarded), single process—not HTTP/network.

| Operation | p50 | p95 |
| --- | ---: | ---: |
| Dashboard | 30.0 ms | 44.8 ms |
| Invoice list | 4.6 ms | 5.1 ms |
| Customer list | 9.9 ms | 14.9 ms |
| Payment list | 6.6 ms | 7.9 ms |
| Statement queue | 17.7 ms | 20.1 ms |
| Reconciliation candidates | 12.9 ms | 13.7 ms |
| Trial balance | 5.8 ms | 6.6 ms |
| Audit verify (2,242 events) | 32.1 ms | 39.5 ms |
| Record payment (write+journal+audit+outbox) | 4.5 ms | 5.8 ms |

The write p95 is materially better than the SQLite baseline because the local portable PostgreSQL cluster is configured with `fsync=off`; this is not a production durability configuration. Reads remain millisecond-scale on a 20 MB dataset. An earlier benchmark run without refreshed planner statistics showed 150—490 ms on balance-view queries; `ANALYZE` after synthetic bulk load removed the bad plan, which is why the bench script now refreshes statistics before measuring. Audit verification is linear in events and needs checkpoints at large history sizes. No concurrency throughput or memory profile was measured. UI/HTTP adds render/network latency not included here.

## 12. Known limitations and unresolved risks

**Required disclosures**

| Domain | Current status |
| --- | --- |
| Bank integration | CSV-based only; no direct bank connectivity |
| Payment provider | HMAC webhook adapter; no live integration with providers |
| Currencies | Single base currency per organization (supported list enforced in the service layer, including DZD); no FX support |
| Infrastructure | Single PostgreSQL primary instance; no high availability (HA) or automated failover |
| Security | No MFA, SSO, or password reset functionality |
| Audit | Tamper-evident, but not immutable against a database administrator with access to the keys |
| Security review | No independent penetration testing or security certification |
| Accounting | No support for closing accounting periods or tax compliance/certification |

**Deliberate scope / product limits**
- Single functional currency; no FX/revaluation. Foreign documents are rejected.
- No accounting-period close/lock; backdated entries are possible.
- PostgreSQL single primary; financial writes serialise on an advisory lock; no HA, read replica or multi-instance claim. In-memory rate limiting and sessions are per process.
- Reconciliation covers transaction matching, not bank-balance/opening-balance reconciliation.
- Statement "excluded" status exists in schema but has no UI/API action.
- Invoice tax is a single rate; fractional quantities and line-level tax engines are unsupported.
- Refunds only from unapplied funds; write-offs/bad-debt workflow not implemented.
- Genuine identical same-day statement rows are conservatively flagged as duplicates and cannot be force-imported through the UI; a human must resolve the case (or use API/manual SQL with audit).
- Headerless files require mapping; header detection is heuristic. The header toggle is not exposed.

**Operational/security residuals**
- No MFA/SSO, password reset, self-service password rotation, device/session management. Admin-issued temporary passwords remain a weakness.
- Audit chain is HMAC-keyed and append-only but has no external checkpoint/anchor; an actor with DB + audit key can rewrite history. Export/signed checkpoints recommended.
- Multipart upload is checked after buffering; a proxy body limit is required for hostile networks.
- CSP allows `'unsafe-inline'` scripts (framework boot); nonce-based CSP is future work.
- Login CSRF depends on Origin presence; non-browser clients omitting Origin are accepted if they have valid credentials.
- No formal penetration test, SAST/DAST, fuzzing, backup/restore drill, or browser/screen-reader matrix.
- Reports are on-screen/print; no CSV/PDF export.
- Outbox consumer is local; no external broker/webhook fan-out.
- No live bank or payment provider integration; the webhook adapter is a shared-secret sandbox interface.

**Not production-ready without**: period locks, password/MFA/SSO, managed secrets, off-host PostgreSQL backups + audit export, external balancing/rate limiting, monitoring/alerting, independent accounting review, and load/security testing.

## 13. Setup and deployment

See [OPERATIONS.md](OPERATIONS.md) for environment variables, migrations, backup, webhook setup, reverse proxy, health, and incident procedures.

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL and the two secrets
npm run db:create                 # creates dev/test/e2e/bench databases
npm run db:migrate
npm run db:seed                   # demo only; refuses production unless explicitly allowed
npm run dev                       # http://localhost:3000
```

Production: `npm run db:migrate`, then `npm run build && npm run start` behind HTTPS, one instance, managed PostgreSQL, `LEDGER_TRUST_PROXY=true` only with a trusted proxy, scheduled outbox dispatch, health checks, backups, secrets from the platform.

Demo login: `ada@northwind.test` / `ledger-demo-2026` (plus controller/analyst/viewer and a second-tenant owner, documented in README).

## 14. Exact commands used to verify

```bash
npm install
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
```

Additional manual smoke: `npm start` (port 3000/3100), `GET /api/health`, sign-in, all main pages, cross-tenant and viewer checks in a Chromium session. Outputs are saved under `docs/evidence/`.

## 15. Features completed, partial, not implemented

**Completed and verified**
- All twelve requested UI areas with real data and working controls.
- Multi-tenant RBAC, session auth, CSRF, org switching, member management.
- Customers, invoices, adjustments/reversals, payments, allocations/refunds/reversals.
- Double-entry ledger with DB-enforced balance/immutability/reversal and trial balance.
- CSV import end-to-end (upload→map→preview→confirm→reconcile eligibility), dedupe and retry of cancelled files.
- Explainable reconciliation, split suggestions, duplicate guard, single confirmed match, undo, opt-in auto-match.
- Exceptions with ownership/status/comments/resolution.
- Reports from persisted data; audit chain; outbox; health; structured logs; create/migrate/reset/seed/verify scripts.
- PostgreSQL schema/triggers, async services, pooled transactions and savepoints.
- 82 automated tests and 7 E2E journeys against PostgreSQL; migrations from a clean database; documentation.

**Partial / constrained**
- Provider integration: local HMAC adapter only; no live provider. Bank integration: CSV only.
- Outbox: local consumer; no external broker.
- Reports: no export; print CSS only.
- Audit: tamper-evident, not externally anchored.
- Reconciliation: no exclusion action; auto-match single-match only.
- Import: headerless/duplicate edge cases documented; no force-import.
- Concurrency: correct but serialised writes, not high-throughput.

**Not implemented (intentional or out of scope)**
- Multi-currency/FX, period close, write-offs, bank balance reconciliation, AP/payroll/inventory.
- MFA/SSO/password reset, email delivery, scheduled background jobs, multi-node/HA PostgreSQL, Docker/K8s.
- CSV/PDF exports, app-level analytics beyond requested reports.

## 16. Evidence supporting completion claims

- **Code**: `src/`, `scripts/`, tests and migrations in the repository; production build output in `docs/evidence/build.txt`.
- **Database**: PostgreSQL schema in `src/db/migrations/0001_init.sql`; pool/transaction layer in `src/db/index.ts`; `db:verify` 15/15.
- **Financial invariants**: triggers in `0001_init.sql`; tests in `ledger.test.ts`, `payments.test.ts`, `invoices.test.ts`, `failure.test.ts`, `concurrency.test.ts`.
- **Tenant isolation**: `tenant.test.ts`, API 404/403 tests, DB cross-tenant triggers, E2E second-tenant check.
- **Idempotency/import**: `payments.test.ts`, `imports.test.ts`, webhook replay tests, file SHA and fingerprint logic.
- **Reconciliation**: `reconciliation.test.ts` (scores, exact sum, split, double-confirm, duplicate acknowledgement, undo, refund guard) and E2E candidate/confirm journey.
- **Audit**: `audit.test.ts` (chain, immutability, metadata tamper detection), UI verification, per-org chain checks.
- **UI**: screenshots in `docs/screens/` (overview, login, reconciliation, settings, credited invoice, trial balance); E2E journeys; page smoke and health output in `docs/evidence/pages-smoke.txt` and `docs/evidence/smoke.txt`; role-gating manual checks (viewer has no ledger/audit/settings chart).
- **Performance**: `docs/evidence/bench.txt` (PostgreSQL 16.9).
- **Security**: `docs/SECURITY.md` with independent review findings and disposition; `npm audit` evidence.
- **Reproducibility**: README and OPERATIONS commands; `db:create`; test/E2E databases; `e2e:serve` resets/seeds its own database.

All completion claims above are tied to executed commands or inspected artifacts. Where a requirement is only partially met or a risk remains, it is stated in §12 and in the linked security/product documents.

