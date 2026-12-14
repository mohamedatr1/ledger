# Testing Strategy and Executed Results

## Approach

Tests are layered around the invariant they protect:

| Layer | Tool | What it proves |
| --- | --- | --- |
| Money/domain units | Vitest | exact parsing/formatting, status derivation, capability rules |
| Database integration | Vitest + real PostgreSQL (`ledger_test`) | triggers, immutability, atomicity, idempotency |
| API | Vitest calling real route handlers with real sessions/cookies/CSRF | auth, authorization, validation, HTTP semantics |
| Cross-tenant | Vitest + API | no IDOR/tenant leakage |
| Failure injection | Vitest transactions | rollback leaves no partial financial state |
| Concurrency | two OS child processes + real PostgreSQL | competing allocations cannot overdraw |
| End-to-end | Playwright/Chromium against production build | real browser → server → DB journeys |
| Performance | `scripts/bench.ts` direct services | reproducible latency/dataset baseline |

Database tests run against a **dedicated PostgreSQL database** (`ledger_test` by default). Each test calls `freshDb()`, which applies migrations once and truncates all application tables with `RESTART IDENTITY CASCADE`. Tests run with a single worker and no file parallelism because they share that database. The suite refuses to use the development database only by convention: `tests/setup.ts` always overwrites `DATABASE_URL` with `TEST_DATABASE_URL` (default `ledger_test`). Never point `TEST_DATABASE_URL` at a database whose data you need.

## How to run

```bash
npm install
npm run db:create            # ledger, ledger_test, ledger_e2e, ledger_bench
npm run typecheck
npm test
npm run build
npm run db:verify            # against a seeded dev DB
npm run test:e2e             # builds, resets ledger_e2e, seeds, starts :3100
npm run bench                # resets ledger_bench and prints JSON metrics
```

`npm run test:e2e` is isolated from the development database: Playwright's web server receives `DATABASE_URL=…/ledger_e2e` and runs `db:reset` + `db:seed` before building and starting. It uses Chromium only.

For a PostgreSQL server not on the default local port, set `TEST_DATABASE_URL`, `E2E_DATABASE_URL` and `BENCH_DATABASE_URL` in addition to `DATABASE_URL`.

## Executed results (final state)

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | **0 errors** (strict) |
| `npx vitest run` | **11 files, 82 tests passed** in 58.85s wall time |
| `npx playwright test` | **7/7 journeys passed**, Chromium, production build on :3100 (1.8m) |
| `npm run db:verify` | **15/15 checks passed** on seeded demo data |
| `npm run build` | **success**, TypeScript clean |
| `npm audit --omit=dev` | **0 production vulnerabilities** at the time of review |
| `npm run bench` | completed against PostgreSQL 16.9; results below |

The 404 log during E2E is the expected cross-tenant isolation assertion. An initial full E2E run timed out on the import upload once; the isolated journey and the subsequent full run both passed. The final recorded run is 7/7.

## Test inventory (82)

| File | # | Coverage |
| --- | --- | --- |
| `money.test.ts` | 8 | precision rejection, exponents (JPY/KWD/DZD), negative/parenthesised, formatting, basis-point tax, safe cap, unsupported-currency rejection |
| `ledger.test.ts` | 9 | balanced posting, unbalanced rejection, DB-level unbalanced post, zero/single-line, immutability, reversal, cancellation, invoice immutability |
| `payments.test.ts` | 9 | idempotency, external-id dedupe, partial allocation, DB caps, refunds, allocation reversal, payment reversal, deterministic random invariant workload |
| `invoices.test.ts` | 3 | credit adjustment, reversal journal, adjustment immutability, cancellation after reversal, credited-vs-paid state |
| `imports.test.ts` | 7 | parse/validate/confirm, duplicate file/fingerprint, skip-invalid, headerless remap, currency/binary rejection, cancelled re-upload |
| `reconciliation.test.ts` | 19 | candidate explanations, exact-sum rule, double-confirm block, DB unique, undo history, split, capacity, duplicate acknowledgement, statement-as-payment, refund guard, auto policy (off by default; positive exact match; below-minimum-score, ambiguous, duplicate-suspicion, reference-mismatch, reference-in-description and date-tolerance negative cases), confirmation score on still-available balance, API cannot spoof `auto` origin |
| `tenant.test.ts` | 5 | service IDOR, dashboard isolation, DB cross-tenant trigger, membership boundaries, unsupported/DZD functional-currency validation at the service layer |
| `audit.test.ts` | 5 | chain verify, UPDATE/DELETE blocks, metadata tamper detection, attribution |
| `failure.test.ts` | 4 | failed allocation leaves no journal/audit/outbox, failed import rollback, invalid customer, simulated crash rollback |
| `concurrency.test.ts` | 1 | two processes race one allocation; exactly one commits |
| `api.test.ts` | 12 | health, login/me/logout, bad password, CSRF, role capabilities, analyst/ledger gates, cross-tenant 404, org switch refusal, money validation + idempotency, webhook signature/replay/tenant scoping, rate limit |
| **Total** | **82** | |

## Required critical scenarios — evidence map

1. **Unequal debits/credits cannot post** — `ledger.test.ts` service rejection, direct DB posting attempt, trigger error; `db:verify` also checks every posted journal.
2. **Posted journal cannot be silently edited/deleted** — `ledger.test.ts`: memo update, line update/delete, journal delete all rejected with `journal_immutable`.
3. **Repeated ingestion does not duplicate payments** — `payments.test.ts` idempotency + external id; `api.test.ts` HTTP replay; `imports.test.ts` file SHA + fingerprint; webhook event replay.
4. **Concurrent allocations cannot double-allocate** — `concurrency.test.ts` spawns two Node processes against PostgreSQL; exactly one 70% allocation commits; payment balance 30%; one journal.
5. **Cross-tenant records cannot be read** — `tenant.test.ts` service isolation, dashboard separation, DB trigger; `api.test.ts` foreign invoice returns 404 and foreign organization switch 403; E2E Sofia cannot see Northwind customers.
6. **Failed reconciliation does not corrupt balances** — exact-sum rejection and duplicate/capacity failures leave the statement unmatched and no attempt; `failure.test.ts` proves rollback of journals/audit/outbox on allocation failure.
7. **Imported transaction cannot be reconciled twice** — `reconciliation.test.ts` status conflict + direct DB unique index; `matched` requires a confirmed attempt.
8. **Reversal preserves complete history** — `payments.test.ts` reversal journals and allocation reversals; `invoices.test.ts` adjustment reversal; original records remain queryable.

Additional: audit metadata tamper detection, analyst cannot post or read trial balance, secret not exposed to viewers, webhook cross-tenant signature rejection.

## End-to-end journeys (7)

1. Unauthenticated redirect → login → real overview metrics → skip link focus.
2. Create customer → create/issue invoice (tax, journal) → record payment → apply to invoice → invoice shows paid and ledger trace.
3. Record payment → upload CSV → preview/confirm import → candidate with score/evidence → confirm reconciliation.
4. Open exception → add comment → move to in-review → history recorded.
5. Trial balance, collections, audit chain, settings, webhook configuration render from real data.
6. Viewer cannot open payment creation; second tenant cannot see Northwind customers; foreign invoice API returns 404.
7. Narrow viewport (390أ—844) remains usable.

## Performance baseline

Environment: Windows 11 (10.0.26300), Intel Core i5-8350U (8 logical cores), 7.9 GB RAM, Node 24.14.1, PostgreSQL 16.9 (portable local cluster with `fsync=off` for development/benchmark speed; not a production setting), x64. Dataset: 1 organization, 120 customers, 800 invoices, 621 payments, 500 allocations, 1,921 journals, 4,042 journal lines, 3,000 statement transactions, 200 exceptions, 2,242 audit events; database 20 MB. `ANALYZE` is run after data generation so planner statistics are current. 25 warm iterations (3 discarded), single process, no HTTP.

| Operation | p50 ms | p95 ms |
| --- | ---: | ---: |
| Dashboard (all panels + trial balance) | 29.99 | 44.77 |
| Invoice list page | 4.60 | 5.12 |
| Customer list page (aggregated CTEs) | 9.93 | 14.88 |
| Payment list page | 6.56 | 7.90 |
| Statement queue page | 17.73 | 20.08 |
| Reconciliation candidates (1 txn, payment window) | 12.85 | 13.69 |
| Reconciliation summary | 2.94 | 4.14 |
| Collections 90 days | 1.10 | 1.27 |
| Aging | 2.37 | 2.51 |
| Trial balance | 5.79 | 6.58 |
| Exception queue | 2.53 | 2.79 |
| Report payload (collections) | 1.68 | 1.96 |
| Audit chain verify (2,242 events) | 32.14 | 39.46 |
| Record payment (write + journal + audit + outbox commit) | 4.52 | 5.84 |

These are direct service calls in one warm process; HTTP/UI rendering and network time are additional. This is **not** a load test. The local portable PostgreSQL cluster is configured with `fsync=off` for development/benchmark speed; do not copy that setting to a production database.

### Performance notes / limits

- Reads are generally millisecond-scale on a 20 MB dataset. The statement queue performs a candidate-hint query per row, and the dashboard aggregates several reports per request; both are still well below interactive thresholds.
- Writes pay for an advisory lock, journal lines, audit hashing and outbox insertion; p95 under 7 ms is acceptable for interactive finance.
- Audit verification is O(events) and will need checkpoints/archival for very large histories.
- No concurrency throughput benchmark: financial writes serialise by design.
- No memory profiling or long-soak test.

## What is not covered

- Real bank/provider integrations, network latency, provider retries beyond replay.
- Multi-instance/multi-node deployment, shared rate limiting, read replicas, failover.
- Browser matrix (only Chromium), screen readers/manual accessibility audit, visual regression.
- Load/stress/soak, backup/restore drill, disaster recovery.
- Email delivery, password reset, MFA, SSO.
- Formal pen test, SAST/DAST, fuzzing of the CSV parser beyond targeted cases.
- Accounting-period close/backdating policy tests (feature absent).
- Multi-currency (feature absent by design).

