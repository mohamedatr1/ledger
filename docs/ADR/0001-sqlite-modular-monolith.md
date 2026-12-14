# ADR 0001 — SQLite, modular monolith, no containers

**Status:** Superseded by [ADR 0009](0009-postgresql.md) for the database engine; the modular-monolith and no-container decisions still stand.

## Context

The product needs ACID financial writes, strong constraints and a reproducible local setup for a single finance team. There is no infrastructure budget, no ops team, and no requirement for horizontal scale. The assignment explicitly warns against unnecessary microservices, Docker or Kubernetes.

## Decision

Use one Next.js deployment and one SQLite database accessed synchronously through `better-sqlite3` in WAL mode. Domain logic lives in server modules; transaction boundaries are explicit (`BEGIN IMMEDIATE`). Database triggers enforce accounting invariants independently of application code. No Docker.

## Consequences

- Zero external services; tests and operations are simple; a database is one file.
- Writes are serialised by SQLite. Throughput is adequate for interactive finance operations, not for high-concurrency ingestion.
- Single-node only. Backup is file-copy + WAL checkpoint; replication requires an external mechanism.
- Migrating to PostgreSQL was identified as a real project: triggers become constraints/PLpgSQL, allocation capacity needs row locks or serializable transactions, and `better-sqlite3` calls become an async repository. This migration was subsequently implemented; see [ADR 0009](0009-postgresql.md).
- A shared limiter and session store would be required before running multiple app instances.
