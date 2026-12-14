# HTTP API — `/api/v1`

Session-authenticated JSON API used by the UI, tests and integrations. Server Components read the domain services directly, but every mutation in the product goes through these endpoints.

## Conventions

- Requests/responses are JSON except the multipart import upload and the webhook.
- Success envelope: `{ "data": ... }`; list responses add `meta` (`page`, `pageSize`, `total`, `totalPages`).
- Errors: `{ "error": { "code", "message", "details"?, "requestId" } }`.
- Money is a **decimal string** in requests (`"1080.00"`), never a float. Responses use integer `_minor` fields. All amounts must use the organization's functional currency.
- Dates are `YYYY-MM-DD`; timestamps are ISO-8601 UTC.
- Pagination query: `page` (1-based), `pageSize` (1–100).
- Codes: `validation_error` 422, `unauthorized` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `duplicate` 409, `invalid_transition` 409, `rate_limited` 429, `unbalanced_journal` 422, `internal_error` 500.

## Authentication and CSRF

Login sets two cookies:

- `ledger_session` — HttpOnly session token.
- `ledger_csrf` — readable CSRF token bound to the session record.

Every `POST/PATCH/PUT/DELETE` must send `x-csrf-token` equal to the CSRF cookie **and** to the session's stored token. `Origin`, when present, must match `Host`. Cross-tenant record ids return 404.

```http
POST /api/v1/auth/login
Content-Type: application/json

{ "email": "ada@northwind.test", "password": "ledger-demo-2026" }
```

| Method | Path | Capability | Purpose |
| --- | --- | --- | --- |
| POST | `/auth/login` | public (rate-limited) | Create session |
| POST | `/auth/logout` | authenticated | Revoke session |
| GET | `/auth/me` | authenticated | User, active org, memberships, capabilities, CSRF token |
| POST | `/session/org` | authenticated + membership | Switch active organization |
| GET/POST | `/organizations` | authenticated | List memberships / create org (creator becomes owner) |

## Customers

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/customers?q=&status=&sort=&page=` | `customers:read` |
| POST | `/customers` | `customers:write` |
| GET | `/customers/{id}` | `customers:read` |
| PATCH | `/customers/{id}` | `customers:write` |

`PATCH` accepts profile fields plus `status: active|archived`. Archiving is refused while the customer has an outstanding issued-invoice balance. The profile is updated in place; financial history is not edited.

## Invoices

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/invoices?q=&status=&customerId=&sort=&page=` | `invoices:read` |
| POST | `/invoices` | `invoices:write` |
| GET | `/invoices/{id}` | `invoices:read` |
| POST | `/invoices/{id}/issue` | `invoices:write` |
| POST | `/invoices/{id}/cancel` | `invoices:write` |
| POST | `/invoices/{id}/adjust` | `invoices:write` |

```http
POST /api/v1/invoices
x-csrf-token: <token>

{
  "customerId": "cus_...",
  "issueDate": "2026-03-01",
  "dueDate": "2026-03-31",
  "taxRateBps": 800,
  "status": "issued",
  "lines": [
    { "description": "Implementation", "quantity": 2, "unitPrice": "500.00" }
  ]
}
```

`status` may be `draft` (no ledger entry) or `issued` (posts immediately). Issued invoice numbers are auto-generated with the organization prefix unless supplied. Cancel requires no active allocations and no adjustments; it posts a reversal journal and is terminal. Adjust posts a credit against Sales Adjustments/AR.

## Payments and allocations

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/payments?q=&status=&method=&source=&from=&to=&sort=&page=` | `payments:read` |
| POST | `/payments` | `payments:write` |
| GET | `/payments/{id}` | `payments:read` |
| POST | `/payments/{id}/allocate` | `payments:write` |
| POST | `/payments/{id}/refund` | `payments:write` |
| POST | `/payments/{id}/reverse` | `payments:write` |
| POST | `/allocations/{id}/reverse` | `payments:write` |

```http
POST /api/v1/payments
{
  "customerId": "cus_...",
  "amount": "1080.00",
  "method": "bank_transfer",
  "receivedAt": "2026-03-04",
  "reference": "REF-1001",
  "idempotencyKey": "optional-client-key"
}
```

Repeating a request with the same `idempotencyKey` returns the existing payment (`duplicate: true`, HTTP 200). A provider payment with the same `(org, provider, externalId)` is also deduplicated.

```http
POST /api/v1/payments/pay_.../allocate
{ "invoiceId": "inv_...", "amount": "1080.00" }

POST /api/v1/payments/pay_.../refund
{ "amount": "100.00", "reason": "Overpayment returned" }

POST /api/v1/payments/pay_.../reverse
{ "reason": "Cheque returned" }
```

Refunds are allowed only from unapplied funds. Reversals require no refunds and no confirmed bank reconciliation; they reverse the receipt and every active allocation with linked journals. Amounts/identities are immutable; allocation reversal is the corrective action.

## Imports

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/imports?status=&q=&page=` | `imports:read` |
| POST | `/imports` (multipart `file`) | `imports:write` |
| GET | `/imports/{id}` | `imports:read` |
| POST | `/imports/{id}/remap` | `imports:write` |
| POST | `/imports/{id}/confirm` | `imports:write` |
| POST | `/imports/{id}/cancel` | `imports:write` |

Upload returns `{ importId, needsMapping, headers, mapping, missing, rowCount }`. Identical files (same SHA-256 within the organization) are rejected with `409` and `details.existingImportId`.

Remap body:

```json
{
  "hasHeader": true,
  "date": 0, "description": 1, "amount": 2,
  "debit": -1, "credit": -1,
  "reference": 3, "counterparty": 4, "currency": -1,
  "dateFormat": "auto"
}
```

Confirm body: `{ "skipInvalid": false }`. Without `skipInvalid`, any invalid row blocks confirmation with the sample row errors. Confirmed imports return `{ imported, skippedInvalid, duplicates, exceptionIds }`.

See [IMPORTS.md](IMPORTS.md) for accepted amount/date formats and duplicate rules.

## Reconciliation

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/reconciliation/statements?status=&q=&from=&to=&importId=&page=` | `reconciliation:read` |
| GET | `/reconciliation/statements?statementId={id}` | `reconciliation:read` |
| POST | `/reconciliation/confirm` | `reconciliation:write` |
| POST | `/reconciliation/reject` | `reconciliation:write` |
| POST | `/reconciliation/unreconcile` | `reconciliation:write` |
| POST | `/reconciliation/auto` | `reconciliation:write` |
| POST | `/reconciliation/record-payment` | `payments:write` |

```http
POST /api/v1/reconciliation/confirm
{
  "statementTransactionId": "stx_...",
  "matches": [{ "paymentId": "pay_...", "amount": "1250.00" }],
  "acknowledgeDuplicate": false,
  "notes": "Reviewed remittance advice"
}
```

Matches must sum exactly to the statement amount. The server recomputes and stores the score/explanation; a client-supplied score is not trusted. A duplicate fingerprint requires `acknowledgeDuplicate: true`.

`record-payment` creates a bank-statement-sourced payment from a positive inflow and reconciles it atomically. `auto` requires the organization policy to be enabled in settings.

## Exceptions

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/exceptions?status=&severity=&type=&assignee=&q=&page=` | `exceptions:read` |
| POST | `/exceptions` | `exceptions:write` |
| GET | `/exceptions/{id}` | `exceptions:read` |
| PATCH | `/exceptions/{id}` | `exceptions:write` |
| POST | `/exceptions/{id}/comments` | `exceptions:write` |

PATCH accepts `status`, `severity`, `assigneeUserId`, `comment`, `resolutionNote`. Transitions: `open ↔ in_review → resolved|dismissed`; closing requires a resolution note; resolved/dismissed are terminal.

## Reports, audit, settings, members

| Method | Path | Capability |
| --- | --- | --- |
| GET | `/reports/{key}?from=&to=` | `reports:read` |
| GET | `/audit?action=&entityType=&q=&from=&to=&page=` | `audit:read` |
| GET | `/audit/verify` | `audit:read` |
| GET/PATCH | `/settings` | `org:read` / `org:manage` (member list and secrets only for managers) |
| POST | `/settings/webhook-secret` | `org:manage` (rotate per-org signing secret) |
| GET/POST | `/members` | `members:manage` |
| PATCH/DELETE | `/members/{userId}` | `members:manage` |

Report keys: `collections`, `aging`, `overdue`, `reconciliation`, `unallocated`, `activity`, `payment-mix`, `trial-balance`, `customers`. Ranges are inclusive UTC dates; default is the last 30 days.

## Provider webhook

```http
POST /api/v1/webhooks/payments/{orgSlug}
x-ledger-timestamp: 1770000000
x-ledger-signature: v1=<hex hmac>
Content-Type: application/json
```

`HMAC-SHA256(organization signing secret, "<timestamp>.<organizationSlug>.<raw body>")`, timestamp within ±300 seconds. Each organization has its own secret (rotatable in Settings by an owner/admin), and the slug is part of the signed string, so a captured body cannot be replayed at another tenant. Replay of the same `eventId` for the organization returns `{duplicate: true}` without a second payment. The signed body's `provider` is required; the unsigned `x-ledger-provider` header is ignored. Supported events: `payment.succeeded`, `payment.refunded`. See [OPERATIONS.md](OPERATIONS.md#webhook-adapter).

## Operational endpoints

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/api/health` | public, no financial data |
| POST | `/api/internal/outbox` | `Authorization: Bearer $LEDGER_INTERNAL_TOKEN`, rate-limited |

`/api/health` publicly returns status, version, time and a minimal database check; the PostgreSQL engine, migration version/schema and outbox backlog are included only when the request presents the internal bearer token. It returns 503 when the database is unavailable.
