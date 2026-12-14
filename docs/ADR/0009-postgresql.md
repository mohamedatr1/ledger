# ADR 0009 — PostgreSQL as the application database

**Status:** Accepted (2026-12-02). Supersedes the database-engine part of [ADR 0001](0001-sqlite-modular-monolith.md); the modular-monolith and no-container decisions remain.

## Context

The finished platform was implemented on SQLite (`better-sqlite3`, WAL, `BEGIN IMMEDIATE`). The delivery requirement changed to run on **PostgreSQL**. The migration must preserve exact money, tenant isolation, immutable posted journals, database-enforced allocation/refund capacity, transactional audit/outbox writes, idempotency and the existing test coverage.

SQLite-specific behavior included synchronous queries, `rowid` ordering, `julianday`, `json_group_array`, `INSERT OR IGNORE`, and a process-wide single-writer model. These do not carry over unchanged.

## Decision

Use **PostgreSQL 16+** as the only application database.

1. **Driver and pooling:** `pg` with a `Pool`. The domain services remain a thin, explicit SQL layer rather than an ORM. The internal `Db.prepare(...).get/all/run` facade is retained but its methods are asynchronous; `?` placeholders are converted to `$1…` so the service code stays readable.
2. **Exact money:** all monetary columns are `BIGINT` minor units. `pg`'s `int8` parser returns JavaScript numbers; the documented 10^15 cap keeps every value and aggregate inside `Number.MAX_SAFE_INTEGER`.
3. **Invariants:** keep the integrity model in the database as CHECK constraints, partial unique indexes, views, and PL/pgSQL trigger functions (journal balance, tenant consistency, immutability, allocation/refund/adjustment capacity, one confirmed reconciliation, audit append-only).
4. **Transactions:** every service write runs through `transaction(fn)`. The outer transaction takes `pg_advisory_xact_lock(910001)`, serialising financial writers across processes; nested calls use `AsyncLocalStorage` to join the same client and become savepoints. This preserves the original `BEGIN IMMEDIATE` safety model without per-row lock ordering bugs.
5. **Ordering:** `audit_events.seq` and `outbox_events.seq` are `BIGSERIAL`; audit-chain verification and dispatch order use `seq`, not SQLite's `rowid`.
6. **Migrations:** the schema is expressed in PostgreSQL SQL and applied transactionally under advisory lock `910002`. `db:reset` drops/recreates the `public` schema; `db:create` creates the four local databases.
7. **Test isolation:** Vitest uses a dedicated database (`ledger_test`) and truncates application tables per test with `RESTART IDENTITY CASCADE`. The concurrency test remains two real OS processes competing on one payment.

## Alternatives considered

- **Stay on SQLite.** Rejected by the explicit delivery requirement; also weaker fit for managed hosting and multiple app processes.
- **ORM (Prisma/Drizzle).** Rejected: the invariant-critical SQL, views and triggers are clearer and more auditable as explicit SQL; an ORM would add a second schema source without removing PostgreSQL-specific logic.
- **`SERIALIZABLE` isolation or per-row `SELECT … FOR UPDATE`.** Viable and more concurrent. Not chosen because the existing workflows check capacity in several places and a single advisory lock is easier to reason about and verify for this scale. Row-level locking is the first step if write throughput becomes a constraint.
- **Keep synchronous-looking code via a worker thread.** Rejected: async/await is native to `pg` and Node; hiding it would make transaction context and error handling harder.

## Consequences

- PostgreSQL is now a required runtime dependency; local setup, backups and monitoring use PostgreSQL tools (`createdb`, `pg_dump`, `pg_restore`, `pg_stat_activity`).
- Financial writes are serialised on one advisory lock. This is correct and adequate for interactive finance, but it is not a bulk-ingestion architecture.
- Tests and E2E now prove the real PostgreSQL schema/triggers, including cross-process concurrency, rather than a SQLite approximation.
- A connection pool introduces new failure modes (pool exhaustion, connection limits) documented in `OPERATIONS.md`; `PGPOOL_MAX` is configurable.
- In-memory rate limits and sessions remain per process; multiple app instances would need shared storage even though PostgreSQL can safely serve them.
- The previous SQLite implementation is retained only in this ADR's history, not in the application or test configuration.
