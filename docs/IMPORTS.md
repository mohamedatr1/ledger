# Statement Imports and Reconciliation Rules

## Accepted files

- CSV/TSV/TXT, UTF-8 (UTF-16 is rejected), maximum 5 MB, maximum 5,000 data rows, 100 columns.
- Binary content and non-CSV extensions are rejected.
- A header row is recommended. Automatic header detection requires a recognisable **date** column and an **amount** column (or both debit and credit columns). If detection fails, the file is stored for manual mapping; the first row is treated as data until you map it.
- Delimiter detection: `,` `;` tab `|`.
- Quoted fields, escaped double quotes, CRLF and embedded newlines are supported.

### Example — signed amount

```csv
Date,Description,Amount,Reference,Counterparty
2026-03-01,"Wire received, invoice 1001",1250.00,REF-1001,Meridian Health
2026-03-02,Monthly account fee,-25.00,,Northwind Bank
```

### Example — debit/credit columns

```csv
Posted,Description,Debit,Credit,Reference
2026-03-01,Deposit,,1250.00,REF-1001
2026-03-02,Account fee,25.00,,FEE-1
```

## Column mapping

| Field | Required | Notes |
| --- | --- | --- |
| date | yes | see date formats |
| description | yes | max 500 chars after whitespace normalisation |
| amount | one of amount / debit+credit | signed; inflow positive |
| debit | with credit | treated as money out (negative) |
| credit | with debit | money in (positive) |
| reference | no | used for matching and fingerprint |
| counterparty | no | used for customer-name evidence |
| currency | no | if present must equal org functional currency |

Amount mode and debit/credit mode are mutually exclusive.

## Amount formats

Parsed exactly to minor units; no floating point. Supported:

| Input | Result (USD) |
| --- | --- |
| `1234.56` | 123456 |
| `1,234.56` | 123456 |
| `1 234,56` | 123456 |
| `1.234,56` | 123456 |
| `(1,234.56)` | −123456 |
| `-25.00` | −2500 |
| `25.00-` | −2500 |

Rules:

- If both `.` and `,` are present, the rightmost separator is decimal.
- A comma with exactly three digits in every group (`1,234,567`) is a thousands separator.
- A single dot is decimal unless it is a repeated three-digit group (`1.234.567` → thousands).
- More fraction digits than the currency supports is an error (`1.005` for USD).
- Zero amounts are rejected; empty/garbage is rejected with the row error.
- Currency symbols/letters are stripped; unknown alpha text still fails validation.

## Date formats

- ISO `YYYY-MM-DD` / `YYYY/MM/DD` / `YYYY.MM.DD`, compact `YYYYMMDD`
- `DD/MM/YYYY`, `MM/DD/YYYY`, `DD-MM-YYYY`, `DD.MM.YYYY`
- `Mar 3, 2026`, `03 Mar 2026`

Format mapping can be `auto`, `ymd`, `dmy`, `mdy`. Auto:

1. If any unambiguous day-first value exists, prefer day-first.
2. Else if any unambiguous month-first value exists, prefer month-first.
3. Else default to month-first for USD, day-first for other currencies.

Invalid calendar dates (Feb 30), years outside 1990–2100, and empty dates fail the row. Ambiguous dates are a documented operational risk; the preview shows the resolved format and operators can remap to an explicit format.

## Validation and preview

Every row is classified:

- **valid** — parses, matches org currency, not a duplicate.
- **invalid** — one or more errors (row number and messages shown).
- **duplicate** — fingerprint matches an earlier imported statement transaction or an earlier row in the same file.

Nothing is written to `statement_transactions` until confirmation. Remapping re-parses every raw row; raw cells are retained.

## Duplicate protection

Two independent controls:

1. **File checksum** — SHA-256 is unique per organization. Uploading the identical file again returns 409 with the existing import id. This prevents accidental repeated imports even if rows would otherwise look new.
2. **Transaction fingerprint** — SHA-256 of `date | amountMinor | reference(lower) | description(normalised)`. Matches are flagged as duplicates during preview and skipped at confirmation. This catches overlapping statement exports.

Duplicate rows are never silently imported. A duplicate skip creates/reinforces an exception for review. There is intentionally **no** “include duplicates” switch in this delivery; if two genuinely identical transactions occur, an operator must resolve the review case rather than bypass dedupe.

## Confirmation

- Requires `preview_ready` state; a confirmed import can never be confirmed again.
- Invalid rows block confirmation unless the operator explicitly sets `skipInvalid`. Skipping creates an import-validation exception and records skipped counts.
- Duplicates are always skipped.
- If no rows would be imported, confirmation fails atomically.
- Confirmation runs in one immediate transaction: statement transactions, import status/counts, exceptions, audit and outbox either all commit or all roll back.

## After confirmation

Imported rows become **statement transactions**, not payments. They have no ledger effect. They enter reconciliation as `unmatched`.

If the statement is the only evidence of a receipt, the operator may “record inflow as payment” from the reconciliation workbench. That creates a bank-statement-sourced payment and reconciles it in one transaction. This is explicit, audited and reversible (unreconcile, then reverse the payment if needed).

## Matching rules (summary)

Candidate payments: same organization/currency, not reversed, remaining reconcilable amount > 0, within ±60 days of the statement date.

Score:

| Evidence | Weight |
| --- | --- |
| exact available amount | +50 |
| partial payment (≥40% coverage) | +22 (less below that) |
| payment exceeds statement by ≤25% | +12 |
| same day | +10 |
| within configured tolerance | +7 |
| within 2× tolerance | +3 |
| ≤14 days apart | +1 |
| >14 days apart | −8 |
| reference exact | +25 |
| reference partial | +14 |
| payment ref appears as a token in description | +12 |
| customer/counterparty full word match | +10 (partial +5) |
| provider-sourced payment | +2 |
| payment already partly reconciled | −5 |
| duplicate statement fingerprint | −20 |

Candidates below 30 are hidden; the top 10 are shown. Auto-match (off by default) requires exact amount, exact reference, within tolerance, score ≥ the configured threshold, a ≥10 point margin, and no duplicate suspicion. “Exact reference” means the statement reference field equals the payment reference/external id; a reference appearing only in the description scores as evidence but is not exact and cannot auto-match. Split matching is human-only.

Confirmation requires the match amounts to sum exactly to the statement amount and the payment's remaining reconcilable capacity. One confirmed reconciliation per statement transaction is enforced by a partial unique index.

## Limits / known edge cases

- No custom delimiter input; detected only.
- No Excel/XLSX, OFX, QIF, CAMT.053 or PDF parsing.
- Headerless files require manual mapping; the header row is treated as data until remapped, so use `skipInvalid` if the raw header would otherwise block confirmation.
- Date and decimal ambiguity follows the documented rules; unusual locales may require explicit date format and may still be ambiguous.
- There is no statement exclusion UI in this delivery.
- No bank balance/opening balance reconciliation.
- Large files are rejected rather than streamed; the 5 MB/5,000-row limit is deliberate.
