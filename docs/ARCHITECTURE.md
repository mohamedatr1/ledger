# Architecture — Ledger

## Shape

```mermaid
flowchart LR
  B[Browser] -->|session cookie + CSRF| N[Next.js App Router]
  N -->|Server Components: reads| S[Domain services]
  N -->|/api/v1: writes & tests| H[withAuth / withPublic]
  H --> S
  S --> T[PostgreSQL serialised transaction]
  T --> V[Tables, views, PL/pgSQL triggers]
  T --> A[Audit hash chain]
  T --> O[Transactional outbox]
  O --> D[Idempotent local dispatcher]
  C[CSV import] --> S
  W[Signed provider webhook] --> S
```

Ledger is a **modular monolith**: one Next.js deployment, one PostgreSQL database, clear server-side domain modules. There are no microservices, message brokers or container orchestration. The scale target is a finance team, not a high-volume payment processor; the simplest architecture that keeps financial invariants is preferred.

### Layers

| Layer | Location | Responsibility |
| --- | --- | --- |
| Presentation | `src/app/(app)`, `src/components` | Server-rendered operational UI; client components only for interaction |
| HTTP boundary | `src/app/api/v1`, `src/server/http.ts` | Session resolution, CSRF/origin checks, capability checks, validation, error envelope |
| Domain | `src/server/*.ts` | Financial workflows and read models; all writes accept an authenticated `ServiceActor` |
| Persistence | `src/db`, `src/db/migrations` | `pg` pool, migration runner and transactions; PostgreSQL constraints/triggers enforce invariants |
| Cross-cutting | `src/lib` | Money, IDs, password hashing, RBAC, CSV/date parsing, formatting, errors |

Server Components read through domain services directly (no internal HTTP hop). Mutations and integration APIs use versioned route handlers, which are also exercised by API tests. Both paths call the same services.

## Data model

```mermaid
erDiagram
  organizations ||--o{ memberships
  users ||--o{ memberships
  users ||--o{ sessions
  organizations ||--o{ customers
  organizations ||--o{ accounts
  customers ||--o{ invoices
  invoices ||--o{ invoice_lines
  invoices ||--o{ invoice_adjustments
  organizations ||--o{ payments
  payments ||--o{ allocations
  invoices ||--o{ allocations
  payments ||--o{ refunds
  organizations ||--o{ journal_entries
  journal_entries ||--o{ journal_lines
  accounts ||--o{ journal_lines
  organizations ||--o{ statement_imports
  statement_imports ||--o{ import_rows
  statement_imports ||--o{ statement_transactions
  statement_transactions ||--o{ reconciliation_attempts
  reconciliation_attempts ||--o{ reconciliation_matches
  payments ||--o{ reconciliation_matches
  organizations ||--o{ exceptions
  exceptions ||--o{ exception_comments
  organizations ||--o{ audit_events
  organizations ||--o{ outbox_events
```

Key derived views:

- `v_invoice_balances` — total, active allocations, adjustments, outstanding.
- `v_payment_balances` — amount, active allocations, refunds, unapplied.
- `v_account_balances` — account debits/credits (available; the trial balance uses a direct query for as-of support).

Balances are never stored as mutable denormalisations. Statuses that can be derived (paid, overdue, partially paid, allocated) are computed from relationships and dates.

## Exact money

- All monetary columns are `BIGINT` **minor units** and are converted from `int8` to safe JavaScript numbers at the driver boundary (`pg` type parser).
- Parsing is string-based (`src/lib/money.ts`); binary floating point is never used for storage or arithmetic.
- Currency exponent is explicit per ISO code: USD 2, JPY 0, KWD 3.
- Excess decimal precision is rejected, not rounded.
- Amounts are bounded at `1e15` minor units, well below `Number.MAX_SAFE_INTEGER`, leaving headroom for aggregate sums.
- A single functional currency per organization; all documents must use it. Non-base currencies are rejected. No silent conversion, no FX model.
- Tax is a basis-point rate applied to the invoice subtotal, rounded half-up to the currency precision.

## Tenancy and authorization

- `org_id` is present on every financial table and every query filters on it.
- Lookups by id also include `org_id`, returning “not found” for another tenant's identifier (no existence leak).
- Cross-entity triggers reject mismatched `org_id` (e.g., an invoice line pointing to another tenant's invoice, a journal line using another tenant's account).
- Session → user → membership → role. The active organization is stored on the session and re-validated against membership on every request.
- Capabilities are checked on the server at the route and service boundary. UI visibility is not a control.
- Only owners can grant/change/remove owner membership. The last owner cannot be removed or demoted.

## Ledger and posting rules

The chart of accounts is created per organization:

| Code | Account | Type | Normal |
| --- | --- | --- | --- |
| 1000 | Cash and Bank | asset | debit |
| 1100 | Accounts Receivable | asset | debit |
| 2000 | Customer Credits | liability | credit |
| 2100 | Tax Payable | liability | credit |
| 3000 | Retained Earnings | equity | credit |
| 4000 | Service Revenue | revenue | credit |
| 4900 | Sales Adjustments | revenue (contra) | debit |
| 6000 | Bad Debt Expense | expense | debit |

Posting map:

| Event | Debit | Credit |
| --- | --- | --- |
| Invoice issued | AR total | Revenue subtotal; Tax payable tax |
| Payment received | Cash amount | Customer credits amount |
| Payment allocated to invoice | Customer credits | AR |
| Refund of unapplied funds | Customer credits | Cash |
| Invoice credit adjustment | Sales adjustments | AR |
| Invoice cancelled | Revenue subtotal; Tax tax | AR total (reversal journal) |
| Allocation reversed | AR | Customer credits (reversal journal) |
| Payment reversed | Receipt and allocation journals are each reversed | — |

Every business event has a journal with `source_type` and `source_id`. Reversals are new journals linked with `reversal_of`; the original is annotated with `reversed_by_journal_id`. Original amounts never change.

### Database-enforced invariants

- `journal_entries` CHECK: total debits = total credits.
- `trg_journal_post_validation`: at least two lines, sums equal, totals match, non-zero, currency = functional currency, no cross-tenant lines. Posting fails otherwise.
- `trg_journal_posted_immutable`: posted journal fields are immutable; only the one-time reversal link may be added.
- Posted journal lines cannot be updated or deleted; posted journals cannot be deleted.
- Issued invoices cannot be financially edited or deleted; issued lines are immutable.
- Allocation insert triggers verify tenant, currency, payment capacity (including refunds) and invoice outstanding.
- Allocations can only be reversed, never edited or deleted.
- Refund triggers prevent refunding more than unapplied funds.
- Adjustment triggers prevent reducing an invoice below zero.
- Payment identity/amount fields are immutable.
- A confirmed reconciliation is unique per statement transaction (partial unique index), and a matched statement transaction requires a confirmed attempt.
- Audit events reject UPDATE/DELETE.

The application also checks invariants with readable errors; the triggers are the last line of defence and are exercised directly in tests.

## Transactions, concurrency and recovery

- PostgreSQL 16 with a `pg` connection pool (`max` 10 by default, configurable with `PGPOOL_MAX`), foreign keys and strict SQL types enabled by the schema.
- Every financial write runs through `transaction(fn)`. The outer transaction executes `BEGIN`, takes a transaction-scoped advisory lock (`pg_advisory_xact_lock(910001)`), and commits or rolls back. This deliberately serialises financial writers, preserving the safety model of the original single-writer design while running on PostgreSQL.
- Nested service calls use `AsyncLocalStorage` to join the same connection and become `SAVEPOINT` / `RELEASE SAVEPOINT` blocks; a nested failure rolls back only the savepoint and is rethrown.
- Balance checks and writes happen in one transaction, so two allocations cannot both observe the same capacity. Payment/invoice capacity is checked in SQL inside the transaction and re-checked by PL/pgSQL triggers.
- Duplicate protection uses partial unique indexes (`payments(org, provider, external_id)`, `payments(org, idempotency_key)`, imports by file SHA-256, one confirmed reconciliation per statement).
- A failure inside the transaction rolls back journal lines, audit and outbox together. There is no partially posted financial event.
- `fn_journal_post_validation` and the immutability triggers mean a code path cannot bypass the accounting rules even with direct SQL.
- The concurrency test spawns two Node processes that race to allocate 70% of the same payment against the real PostgreSQL database. Exactly one commits; the other receives a domain error. Verified in `tests/concurrency.test.ts`.
- Outbox events are inserted in the same transaction as the business change. Dispatch claims events inside the serialised transaction and inserts `(event, consumer)` deliveries under a unique constraint, so repeated dispatch is at-least-once delivery with idempotent consumption.
- Retries are only used for safe operations: idempotency-keyed payment creation and outbox delivery. There is no blind retry around an allocation or reversal.
- The advisory lock is deliberately conservative: it serialises financial writes across application instances that share the database, so correctness does not depend on a single Node process. Throughput is suitable for interactive finance, not bulk parallel ingestion.
- `npm run db:reset` drops and recreates the `public` schema, then re-applies migrations; it is refused in production unless explicitly overridden. `npm run db:create` creates the expected databases; migrations are forward-only and applied transactionally under an advisory lock.

## Import pipeline

1. `POST /api/v1/imports` multipart upload (≤5 MB, UTF-8, ≤5,000 data rows).
2. Extension/size/binary checks; SHA-256; same-org checksum uniqueness.
3. CSV parser handles quoted fields, CRLF, embedded newlines and BOM; delimiter detection.
4. Header detection requires a date and amount/debit-credit pairing. Otherwise the user maps columns.
5. Mapping supports a signed amount column **or** debit/credit columns; reference, counterparty and currency are optional. Date format is auto/ymd/dmy/mdy.
6. Each row is parsed to minor units (locale-aware amount parser), validated (date, amount, currency, description), fingerprinted (`date | amount | reference | description`), and checked against existing statement transactions and earlier rows.
7. Preview shows valid/invalid/duplicate rows with errors; nothing is created yet.
8. Confirmation requires valid rows, rejects invalid rows unless `skipInvalid` is explicitly selected, skips duplicates, creates `statement_transactions`, and records counts plus exceptions.
9. Confirmed statement transactions enter the reconciliation queue.

A confirmed import cannot be re-confirmed. A cancelled import created no transactions. Duplicate rows remain in the import report for review.

## Reconciliation engine

- Candidate source: same organization/currency, non-reversed payments, with remaining reconcilable amount (`amount − refunds − confirmed matches`), within ±60 days.
- Score components: exact/partial/over amount (up to 50), date distance (10 to −8), reference exact/partial/in-description (25/14/12), customer/counterparty match (10/5), provider bonus (2), already-partly-reconciled penalty (−5), duplicate suspicion penalty (−20). Clamped 0–100.
- Candidates below 30 are not shown; top 10 are returned with a reason list and weights.
- Split suggestions only group payments of the same customer whose available amounts sum exactly, within tolerance + 3 days; at most three, two- or three-way.
- **Auto-match is off by default.** When enabled, it only confirms exact-amount, exact-reference, in-tolerance, unambiguous candidates (score ≥ configured minimum, margin ≥ 10, no duplicate suspicion). Every auto-confirmation is audited with origin `auto`. “Exact reference” means the statement transaction’s reference field equals the payment’s reference or external id after normalisation; a payment reference that merely appears inside the statement description is supporting evidence only and never satisfies auto-match. Confirmation origin is decided inside the service (manual via the API; `auto` only from the internal auto-reconcile path), and confirmation scores are recomputed from the payment balance still available at confirmation time (after refunds and prior reconciliations), matching the score shown to the user.
- Human confirmation requires matches to sum exactly to the statement amount. The server recomputes the score/explanation; it does not trust a client score.
- Statement transactions can only be matched once. Confirmation, undo, rejection and their explanations are retained.

Reconciliation does **not** alter the ledger. It is an operational bank-evidence assertion.

## Reports

- Collections: payments by received date, excluding reversed, inclusive UTC dates.
- Aging: current, 1–30, 31–60, 61–90, 90+ from invoice due dates and current balances.
- Overdue: current outstanding on overdue issued invoices, oldest first.
- Reconciliation: statement status counts/value in range, confirmed/rejected/reversed attempts, split matches, average score, duplicate rows.
- Unapplied cash: non-reversed payments with unallocated > 0.
- Activity: monthly invoiced/collected/journal volume.
- Payment mix: gross payments by method, excluding reversed.
- Trial balance: posted journal lines, as-of date; debits must equal credits.
- Customer balances: top outstanding customers.
- Customer statement: invoice/debit, allocation/credit, allocation reversal/debit, adjustment/credit, cancellation/credit; opening balance and running balance; unapplied funds shown separately.

## Audit and outbox

- Each audit event includes actor (id and label), action, entity, summary, metadata, IP, timestamp, previous hash and hash.
- Hash canonicalisation sorts keys recursively and covers nested metadata and IP. The chain is HMAC-SHA256 keyed by `LEDGER_AUDIT_KEY` (required in production).
- Verification recomputes the entire chain with the key and reports the broken event. It proves internal consistency under that key, not the truth of the event; financial evidence lives in journals/source records. There is no external checkpoint/anchor.
- The audit table is append-only via triggers. A database administrator can drop triggers; verification detects the resulting inconsistency because hashes no longer match (demonstrated in tests).
- Outbox event types include payment received/allocated/refunded/reversed, invoice issued/paid/cancelled/adjusted, import confirmed, reconciliation confirmed/reversed, exception opened/updated, customer created.
- The bundled consumer is a local activity delivery log. No external broker or webhook fan-out is claimed.

## Frontend

- App Router route group `(app)` provides the authenticated shell; `/login` is outside it.
- Server Components render all financial tables and reports from persisted data.
- Small client components handle forms, candidate selection, org switching, file upload, and confirmation dialogs. Every button posts to a real endpoint (or opens a real form); there are no static mock rows or hardcoded metrics.
- Design system in `globals.css`: warm paper background, dark green rail, serif display, tabular numerals, semantic badges and accessible focus states. CSS-only responsive layout; no chart library.
- Controls respect capabilities: unauthorised actions are suppressed in navigation and pages show an explicit refusal; direct API calls are still rejected server-side.

## Operational boundaries

- Deployment target is one application instance; no horizontal-scaling or HA claim. PostgreSQL permits multiple app processes against one database (writes still serialise on the advisory lock), but in-process rate limits and sessions would need shared storage.
- No background scheduler is bundled; outbox dispatch is exposed via an authenticated endpoint and a CLI script, intended for cron/ops.
- Single-process in-memory rate limiting; a multi-instance deployment needs a shared limiter.
- Webhooks are HMAC-verified per organization with the organization slug in the signed string, a timestamp window and an organization-scoped event id. Secrets are random at organization creation and rotatable by an owner/admin.
- No live provider or bank is contacted. The adapter is a local/sandbox interface with test signatures.
