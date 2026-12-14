# Product Definition — Ledger

## Problem

Small finance teams reconcile bank activity against invoices and payment records using spreadsheets, exported statements and memory. The failure modes are predictable: duplicate payment records, unexplained differences, invisible partial payments, no reliable audit trail, and spreadsheet arithmetic that cannot be defended.

Ledger provides a trustworthy operational view: obligations, cash received, how it was applied, what the bank says arrived, what has been matched, and what remains unresolved.

## Users and jobs

| Persona | Primary job | Needs |
| --- | --- | --- |
| Finance owner / admin | Control access and policy | Member management, org settings, exceptions, reports, audit |
| Controller | Close the month | Record/apply payments, issue invoices, import statements, reconcile, adjust, reverse |
| Analyst | Prepare the work | Read financials, upload statements, comment on exceptions |
| Viewer / auditor | Inspect | Read-only operational data and reports (ledger/audit require controller or above) |

A user may belong to multiple organizations. The active organization is held on the session; every query is scoped to it. Creating an organization makes the creator its owner.

## Core workflows

1. **Set up** — create organization (functional currency is fixed at creation), add customers.
2. **Bill** — issue an invoice. Issuing posts receivable/revenue/tax as one balanced journal. Issued amounts are immutable; corrections use credit adjustments or cancellation with a reversal journal.
3. **Collect** — record a payment (manual or provider event). Cash/credits are posted. Applying the payment to invoices is a separate, reversible allocation.
4. **Import** — upload a bank CSV. Detect columns, validate every row, review the preview, confirm. Nothing is imported until confirmation. Same-file uploads are blocked by SHA-256; overlapping transaction fingerprints are flagged and never silently duplicated.
5. **Reconcile** — compare statement transactions with recorded payments. The engine explains candidate scores. A human confirms, or the organization explicitly enables a conservative auto-match policy. A statement transaction has at most one confirmed reconciliation; undoing preserves history.
6. **Resolve** — unmatched, ambiguous, duplicate, over/underpayment and reversal cases become exceptions with an owner, comments and resolution note.
7. **Report** — collections, aging, overdue, reconciliation health, unapplied cash, activity, trial balance, customer balances and statements.

## Domain state model

### Invoice

| Stored status | Meaning |
| --- | --- |
| `draft` | Editable, not posted, no ledger impact |
| `issued` | Posted to ledger; financial fields immutable |
| `cancelled` | Original journal reversed; terminal |

Derived operational display state from balance and due date: `paid` (outstanding ≤ 0), `overdue` (outstanding > 0 and due date before today), `partially_paid` (some allocations and outstanding > 0), `open` (issued, unpaid, not due). These are computed, never stale stored flags.

### Payment

Stored status is derived from allocations and refunds: `unallocated`, `partially_allocated`, `allocated`, `partially_refunded`, `refunded`, `reversed`. `reversed` is terminal. Amounts and identities are immutable; corrections are reversal entries.

### Allocation

Active or explicitly reversed. No hard delete. Reversal posts a compensating journal and records who/why/when.

### Statement transaction

`unmatched`, `matched`, `excluded` (reserved; no UI action in this delivery). Matching requires a confirmed reconciliation record. A confirmed match can be undone, returning the transaction to `unmatched` while keeping the reversed attempt.

### Reconciliation

Attempts are `confirmed`, `rejected` or `reversed`; at most one `confirmed` per statement transaction. Matches sum exactly to the statement amount. Split matches use the same confirmation mechanism.

### Exception

`open → in_review → resolved | dismissed` with a reopening path back to `open`. Resolved/dismissed are terminal for that record; recurrence requires a new exception. Resolution requires a note.

## Definitions

- **Collected** — gross recorded payments by received date in an inclusive UTC date range, excluding payments whose status is `reversed`. Refunds are shown on the payment but not netted from collections.
- **Outstanding receivable** — Σ issued invoice total − active allocations − invoice adjustments, current, where positive.
- **Overdue** — outstanding on issued invoices whose due date is before today (UTC).
- **Unapplied cash** — Σ payment amount − active allocations − refunds, for non-reversed payments.
- **Matched** — statement transaction with one confirmed reconciliation; the matched value is the statement amount.
- **Trial balance** — posted journal lines only, aggregated per account. Debits must equal credits.

## Role capabilities

| Capability | Owner | Admin | Controller | Analyst | Viewer |
| --- | :-: | :-: | :-: | :-: | :-: |
| Read org, customers, invoices, payments, imports, reconciliation, exceptions, reports | ✓ | ✓ | ✓ | ✓ | ✓ |
| Write customers | ✓ | ✓ | ✓ | ✓ | — |
| Write/issue/adjust/cancel invoices | ✓ | ✓ | ✓ | ✓ | — |
| Write/apply/refund/reverse payments | ✓ | ✓ | ✓ | — | — |
| Create/remap/confirm/cancel imports | ✓ | ✓ | ✓ | ✓ | — |
| Confirm/reject/undo reconciliation, auto-match | ✓ | ✓ | ✓ | — | — |
| Write exceptions and comments | ✓ | ✓ | ✓ | ✓ | — |
| Ledger trial balance / audit history | ✓ | ✓ | ✓ | — | — |
| Organization settings and members | ✓ | ✓ | — | — | — |

Only an owner can grant, change or remove the owner role. The server enforces these rules; navigation visibility is only a convenience.

## Non-goals / explicitly out of scope

- Certified statutory accounting, tax filing, or bank transfer execution.
- Live bank APIs or live card acquiring; no card data storage.
- Multi-currency accounting and FX revaluation.
- Fractional invoice quantities; invoice-level tax rate rather than line-level tax engines.
- Accounts-payable, purchase orders, payroll, inventory, budgeting.
- Email delivery, password reset, MFA, SSO, SCIM.
- Automated statement retrieval, scheduled imports, or a background job runner beyond the outbox dispatcher.
- Bank balance reconciliation (statement transaction matching only).
- Write-offs/bad debt workflow (account exists, workflow does not).

## Assumptions

- Each organization has one functional currency and a chart of accounts created at onboarding.
- A payment is money received. Applying it to an invoice is an allocation. A bank statement transaction is external evidence, not automatically a payment; it can be recorded as one explicitly.
- A confirmation of reconciliation is an operational assertion, not a journal entry.
- Dates are stored as ISO calendar dates and timestamps in UTC. The organization timezone is retained for context and display, but report boundaries and “today” are UTC.
- Users are trusted staff; authorization is about least privilege and tenant separation, not hostile insiders with database access.
