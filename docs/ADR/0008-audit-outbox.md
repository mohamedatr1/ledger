# ADR 0008 — Hash-chained audit and transactional outbox

**Status:** Accepted

## Context

Financial changes need a defensible trail, and event publication must not drift from the database state. There is no external broker or queue.

## Decision

- Every business write appends an audit event in the same transaction: actor, action, entity, summary, metadata, timestamp, previous hash, hash.
- Hash canonicalisation recursively sorts keys so nested metadata and IP are covered. The chain is HMAC-SHA256 keyed by `LEDGER_AUDIT_KEY`; events are verified by recomputation.
- Triggers reject UPDATE/DELETE on audit events. Verification detects tampering that bypasses the triggers.
- Outbox events are inserted in the business transaction with a dedupe key. A dispatcher claims events under an immediate transaction and records `(event, consumer)` deliveries with a unique constraint.
- The bundled consumer is a local delivery log; no external webhook fan-out is claimed.

## Consequences

- Audit and business state are atomic; there is no “write succeeded, audit failed” window.
- Chain verification cost grows with organization history; the audit page verifies on demand (small/medium datasets). Archival/checkpointing is future work.
- A database administrator who also holds the application audit key can alter the schema and recompute the chain; the chain is tamper-evident, not tamper-proof. Off-host append-only export/signed checkpoints are recommended for production.
- Outbox delivery is at-least-once with idempotent consumers; retries are bounded and recorded.
