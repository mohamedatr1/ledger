# Ledger — Portfolio Demo Guide

This guide is for recording short product videos and taking screenshots without
preparing data by hand. The development database (`ledger`) is seeded with a
month-end workspace rich enough to fill every table and report.

## Start clean

The portable PostgreSQL cluster must be running (local port `55432`; see
`.env.local` and `README.md`). Then:

```bash
npm run db:reset
npm run db:seed
npm run dev
```

Open the URL printed by Next.js (usually http://localhost:3000 or
http://localhost:3001 if another app already uses 3000).

`db:reset` drops and recreates the `public` schema. Use it only for this local
demo database.

## Demo accounts

Password for all users: **`ledger-demo-2026`**

| Email | Organization | Role | Suggested use |
| --- | --- | --- | --- |
| `ada@northwind.test` | Northwind Studio | Owner | Main tour: everything enabled |
| `marcus@northwind.test` | Northwind Studio | Controller | Finance operations view |
| `priya@northwind.test` | Northwind Studio | Analyst | Read-only/reporting view |
| `tom@northwind.test` | Northwind Studio | Viewer | Show read-only guardrails |
| `sofia@harbor.test` | Harbor Logistics | Owner | Show tenant isolation (different data) |

## What is in the Northwind workspace

After `npm run db:seed` (across both organizations: 25 customers, 29 invoices and 27 payments):

- 24 customers in Northwind, including 16 showcase accounts with `.test` emails; Harbor Logistics has one.
- 28 Northwind invoices covering paid, partially paid, open, overdue, draft and cancelled
  states across every aging bucket.
- 26 Northwind payments using bank transfer, card, check, cash and direct debit, with
  allocated, partially allocated, unallocated and reversed examples.
- 2 confirmed Northwind bank-statement imports with 30 statement transactions: matched,
  unmatched, duplicate and fee rows.
- 10 Northwind exceptions of varied type/severity/status, including an in-review
  suspicious-activity case, a resolved duplicate-payment reversal, and a
  dismissed import duplicate.
- A complete double-entry journal history, outbox events and a verified
  135-event Northwind audit chain (139 events across both tenants).

Harbor Logistics is a separate tenant with its own customer, invoice and payment
so you can demonstrate isolation.

## Suggested 4-minute video outline

1. **Overview (30s)** — sign in as Ada, land on “The state of the books”:
   collections chart, outstanding receivables, aging, reconciliation health,
   latest activity. Point out that every number comes from persisted records.
2. **Receivables (45s)** — Customers → pick a customer → show balance and
   statement; Invoices → show `partially_paid`, `paid`, `overdue` and `draft`
   examples; open an invoice and show the Ledger trace.
3. **Payments and ledger (45s)** — Payments list (paginated, multiple methods,
   reversed receipt REF-2017); open a payment showing allocations/refunds;
   Reports → Trial balance → debits equal credits.
4. **Import and reconciliation (60s)** — Imports → open
   `northwind-reserve-account.csv` → show preview/confirmation result. Then
   Reconciliation workbench → open an unmatched row → show candidate scores and
   reasons, and a confirmed matched row. Optional: record a fresh import using
   `demo-data/statement-demo.csv`.
5. **Exceptions and audit (40s)** — Exceptions → open the critical suspicious
   transfer (in review) and the resolved reversal case; show comments/history.
   Audit history → verify chain.
6. **Admin and tenant isolation (20s)** — Settings (roles, chart of accounts,
   webhook endpoint) and switch to Harbor Logistics or sign in as Sofia.

## Suggested screenshot set

Refreshed screenshots live in `docs/screens/`:

`login.png`, `overview.png`, `customers.png`, `invoices.png`, `payments.png`,
`imports.png`, `reconciliation.png`, `exceptions.png`, `reports.png`,
`trial-balance.png`, `audit.png`, `settings.png`, `organizations.png`.

They were captured at 1440×1000 against the seeded workspace. Re-capture after
any UI change.

## Optional live-import demo file

`demo-data/statement-demo.csv` contains five synthetic rows for recording the
upload → map → preview → confirm flow without editing a CSV first. All
counterparties and amounts are fictional.

## Resetting after recording

Run `npm run db:reset && npm run db:seed` again. This restores the exact demo
dataset and resets the screenshots' state.
