# ADR 0006 — File-based imports create statement transactions, not payments

**Status:** Accepted

## Context

A bank statement is external evidence; a payment record is the organization's assertion that money was received. Conflating them makes reconciliation circular (the import would “match” itself) and risks double-counting cash. Real bank APIs are unavailable.

## Decision

- Support UTF-8 CSV uploads with validation, mapping, preview, dedupe and explicit confirmation.
- Store imported rows in staging (`import_rows`) and confirmed rows as `statement_transactions`.
- Statement transactions do **not** post journals and are not payments.
- When no payment exists, an operator can explicitly “record inflow as payment”, which creates a payment and immediately reconciles it, all in one transaction.
- Block identical files by SHA-256; skip content-fingerprint duplicates and raise an exception for review.
- Do not invent live bank credentials.

## Consequences

- Reconciliation has two independent sides and is meaningful.
- Some deposits are not payments (fees, transfers, refunds); they remain statement transactions and are reviewed as exceptions, not forced into cash.
- A statement-only inflow requires an explicit human action to become a payment.
- CSV format ambiguity (date order, decimal separators) is handled deterministically and documented; unusual formats require remapping or fail visibly.
