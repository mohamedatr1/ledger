# ADR 0003 — Append-only double entry with reversals and database triggers

**Status:** Accepted

## Context

Corrections must not rewrite financial history. Application-only checks are bypassable by future code or direct SQL. The ledger must remain balanced and traceable to business events.

## Decision

- Every posting creates a journal with debit/credit lines, source type/id and a per-org sequence number.
- Draft journals are transient inside the posting transaction. Posting transitions to `posted` and the database trigger verifies line count, balanced totals and functional currency.
- Posted journals and lines are immutable. Corrections create linked reversal journals; the original keeps a one-time `reversed_by_journal_id` annotation.
- Issued invoice amounts/lines are immutable; cancellation posts a reversal. Credit adjustments can be reversed (new journal + reversal state) but never edited/deleted. Allocation/refund capacity is enforced by triggers as well as services.
- A verify script re-checks invariants across the database.

## Consequences

- History is auditable; “delete the mistake” is not available.
- Some operations require explicit compensation (adjustment, reversal, correction journal) rather than editing.
- Triggers add complexity and must be tested directly; they also make direct bulk corrections harder, which is intentional.
- PostgreSQL trigger errors are mapped to domain errors at the HTTP boundary.
