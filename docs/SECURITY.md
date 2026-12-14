# Security Model and Review

## Scope and assets

Assets: financial records and balances, customer data, credentials/sessions, tenant boundaries, audit history, imported statements, provider signing secrets, availability of the app/database.

Actors: unauthenticated internet client; authenticated member of one organization; privileged member (owner/admin); provider webhook sender; reverse-proxy/operator; database administrator; malicious or careless staff user.

Trust boundaries:

1. Browser → Next.js (cookies, CSRF, origin, rate limits)
2. HTTP API → domain services (capability checks, validation)
3. Services → PostgreSQL (parameterised SQL, pooled transactions, triggers)
4. Provider → webhook (per-org HMAC, timestamp, replay key)
5. App → operator (secrets, backups, logs)

## Controls implemented

### Authentication and sessions

- Salted scrypt password hashes (`N=16384, r=8, p=1`), timing-safe comparison, dummy work for unknown emails.
- 256-bit session tokens; only SHA-256 hashes stored. HttpOnly, SameSite=Lax, Secure in production.
- 7-day expiry; new session on login; logout revokes; disabled users rejected per request.
- Active organization re-validated against membership on every request.
- Generic authentication failure message; failed attempts logged with hashed email and IP; no password/token logging.
- Login rate limits: 200/min global, 10/IP/5 min, 8/hashed-email/5 min. Tested 429.
- No MFA, SSO, password reset or self-service password change (**accepted limitation**).

### Authorization and tenancy

- Five roles with explicit capabilities in `src/lib/rbac.ts`.
- Server-side checks on every route and on sensitive service operations. UI visibility is never the control.
- All queries filter by `org_id`; id lookups also filter, returning 404 for another tenant.
- Cross-tenant triggers reject mismatched customer/invoice/payment/journal/reconciliation relationships.
- Only an owner can grant, change or remove the owner role; the last owner cannot be removed/demoted.
- Ledger posting requires `ledger:post`; analyst/viewer roles cannot post. Analyst invoice write removed in the final hardening pass.
- Trial balance, chart of accounts, audit history and dashboard audit/ledger blocks are capability-gated.
- Organization listing and settings responses omit the webhook secret and member directory for non-managers.

### CSRF, headers, XSS, SQL injection

- Per-session CSRF token stored in the DB, mirrored in a readable SameSite cookie; mutations require header = cookie = session token. Origin, when present, must match Host.
- CSP (default-src self, frame-ancestors none, object-src none), HSTS, nosniff, DENY framing, referrer policy, permissions policy, COOP.
- React auto-escaping; no `dangerouslySetInnerHTML`, `eval` or raw HTML injection. Imported text is rendered as text.
- All SQL parameterised; dynamic sort/filter/order clauses are selected from whitelists; LIKE input escaped with `ESCAPE '\'`.
- Web pages exclude demo credentials in production builds; seeding demo users in production requires `LEDGER_ALLOW_DEMO_SEED=1`.

### Webhooks

- Per-organization signing secret (random at creation; owner/admin can rotate in Settings; rotation audited).
- Signature = `HMAC-SHA256(secret, "<timestamp>.<orgSlug>.<raw body>")`, timestamp window ±300 s.
- Body `provider` is required and signed; the unsigned provider header is ignored.
- Replay protection by `(organization, eventId)` unique index, independent of provider; duplicate returns 200 without a second payment.
- Card data is never accepted or stored; only provider transaction ids/references.

### Financial abuse and integrity

- No negative/zero payment, allocation, refund or adjustment amounts.
- Exact integer minor units; precision and 1e15 cap enforced.
- Allocation/refund/adjustment capacity enforced in services and database triggers.
- Idempotency keys and external payment ids are unique per organization.
- Reversal/correction paths replace editing; posted journals and issued invoice amounts are immutable.
- Refunds are blocked while a payment has a confirmed reconciliation; reversals require no refunds and no confirmed reconciliation.
- A statement transaction cannot have two confirmed reconciliations (partial unique index).
- Imports: 5 MB / 5,000 rows / 100 columns, UTF-8 validation, binary rejection, SHA-256 file dedupe, content fingerprint duplicate detection.
- A transaction-scoped PostgreSQL advisory lock serialises financial writes; a two-process race test proves only one competing allocation commits.
- One full functional currency; foreign currency is rejected, never silently converted.

### Audit and operations

- Audit events written in the same transaction as the change; append-only triggers; recursive canonicalisation covers metadata and IP.
- HMAC-SHA256 chain keyed by `LEDGER_AUDIT_KEY` (required in production). Chain verification recomputes every event and returns the broken id.
- Health endpoint is public but minimal; details are gated by `LEDGER_INTERNAL_TOKEN`. Raw database errors are not returned.
- Structured logging with request ids and redaction of password/token/cookie/signature keys.
- Error responses hide stack traces and SQL constraint internals in production.
- `npm audit --omit=dev`: **0 vulnerabilities** in production dependencies at review time.
- No Docker/secrets in git; `.env.local` is ignored.

## Threat model and outcomes

| Threat | Mitigation | Residual |
| --- | --- | --- |
| Credential stuffing / brute force | scrypt, generic errors, per-IP/email/global limits, failed-login logs | No lockout/MFA; distributed attacks still possible; per-email cap 8/5 min |
| Session theft / fixation | HttpOnly token, rotation on login, hash storage, expiry, CSRF binding | No device management; stolen cookie valid until expiry/revocation |
| CSRF | Session-bound token + cookie + Origin check + SameSite | Login CSRF relies on Origin; non-browser clients omitting Origin are allowed |
| Broken access control / IDOR | Capability checks, org-scoped queries, 404 on foreign ids, DB tenant triggers | Future routes must keep using the wrappers; no automated route inventory test beyond exercised endpoints |
| Cross-tenant leak via webhook | Per-org secret + signed org slug + org+event replay key | Anyone with one org's secret can post to that org only; no provider allow-list |
| Webhook replay/forgery | HMAC, timestamp, unique event, provider signed | Secret leakage remains credential compromise; no asymmetric signatures |
| SQL injection | Parameterised queries, whitelists, no string interpolation | Raw SQL in scripts/reports still reviewed manually |
| XSS | React escaping, CSP, no raw HTML | CSP allows `'unsafe-inline'` scripts required by the framework boot; tighten with nonces in a future deployment |
| Import abuse | Size/row/column/encoding limits, parser, per-user import rate limit, no execution | Multipart is buffered before the 5 MB post-parse check; enforce a proxy body limit |
| Financial manipulation | Integer money, caps, triggers, immutability, reversals, audit | No accounting-period lock; backdated entries are possible |
| Audit tampering | Append-only triggers, hash chain, HMAC key, verification | A DB administrator with the key can rewrite history; no external anchor/checkpoint |
| Secret leakage | Env/ignored files, per-org webhook secrets, response sanitisation, redacted logs | Demo docs contain demo credentials; never deploy seeded demos publicly |
| Error leakage | Generic 500s, request ids, reduced health, no constraint text | 4xx validation messages intentionally descriptive |
| DoS | Rate limits, body caps, serialised financial writes, health checks | In-memory limiter is per instance; no WAF/queue; scrypt CPU is still attack surface |

## Independent review findings and disposition

Two read-only reviews (architecture/code and security) were performed against the implementation. Findings were validated and the following were remediated:

| # | Finding | Severity | Status | Remediation |
| --- | --- | --- | --- | --- |
| 1 | Webhook signature not bound to tenant; global secret | Critical | **Fixed** | Per-organization random secret; org slug included in HMAC; body provider required; replay key `(org,eventId)` |
| 2 | Audit canonicalisation dropped nested metadata from the hash | High | **Fixed** | Recursive key-sorted canonicalisation; IP included; HMAC key |
| 3 | Credit adjustments could never be reversed and blocked cancellation | High | **Fixed** | Reversal service, journal, state, UI, trigger immutability, cancellation guard uses active adjustments |
| 4 | Proxy headers were trusted unconditionally for rate keys | High | **Mitigated** | Trust only with `LEDGER_TRUST_PROXY=true`; global login throttle; docs |
| 5 | Owner role could be demoted/removed by an admin | High | **Fixed** | Only owners may change/remove an owner; last-owner guard |
| 6 | Refund allowed while a payment had a confirmed reconciliation | Medium | **Fixed** | Refund blocked until unreconciled |
| 7 | Non-2-decimal currencies broke allocation/reconciliation forms | Medium | **Fixed** | Currency-aware `minorToDecimalString` everywhere |
| 8 | Split confirmation could not acknowledge duplicates | Medium | **Fixed** | Duplicate acknowledgement lifted to panel level |
| 9 | Exception assignee could not be cleared / empty FK | Medium | **Fixed** | Empty value normalised to null; select sends null |
| 10 | Capability model inconsistent (`postJournal` used invoice capability; analyst could post) | Medium | **Fixed** | `ledger:post`; analyst invoice write removed; ledger/report gates |
| 11 | Dashboard/settings exposed audit/trial balance/accounts to roles lacking capabilities | Medium | **Fixed** | Capability-gated panels/queries |
| 12 | Cancelled import could never be retried | Medium | **Fixed** | Safe reuse of cancelled/failed import record (no financial rows exist) |
| 13 | Demo credentials shown in production UI | Medium | **Fixed** | Hidden in production; production seed guard |
| 14 | Body limits only checked Content-Length | Medium | **Mitigated** | Streaming JSON cap at 2 MB; multipart still relies on content-length + post-parse 5 MB; proxy limit documented |
| 15 | No accounting-period lock / backdating | Medium | **Not implemented** | Documented limitation; requires period-close design |
| 16 | No password change/MFA/password reset | Medium | **Not implemented** | Accepted scope; documented |
| 17 | Audit chain has no external anchor | Medium | **Residual** | HMAC raises the bar; recommend signed checkpoints/off-host export |
| 18 | Rate-limit map bounded only by opportunistic pruning | Low | **Residual** | Single-instance memory; monitor; use external limiter in production |
| 19 | Health/error detail leakage | Low | **Fixed** | Minimal public health; no raw DB error; internal token for detail |
| 20 | Genuine identical statement rows are always treated as duplicates | Low | **Documented** | Conservative by design; requires review/override outside current UI |
| 21 | Reconciliation origin spoofable via API (`origin: "auto"` in request) | Medium | **Fixed** | `origin` removed from `reconcileSchema` and the public service signature; origin is internal (manual via API, `auto` only from `autoReconcile`), also recorded in audit metadata |
| 22 | Recorded confirmation score used original payment amount instead of still-available balance | Medium | **Fixed** | Confirmation scoring now uses actual refunded/reconciled balances (and real method/source/external id); regression test asserts recorded score equals the candidate score shown |
| 23 | Organization could be created in an unsupported currency (format-only check) | Medium | **Fixed** | Service-layer validation against the supported currency list in `money.ts` (now including DZD); API schema also refines; tests cover rejection and DZD acceptance |

## Verified sound

The reviews specifically verified: journal posting/immutability and balance triggers; allocation/refund caps; PostgreSQL advisory-lock concurrency; tenant scoping and cross-entity triggers; one-confirmed-reconciliation rule; CSRF token binding; scrypt/session handling; absence of SQL injection/XSS sinks; import limits; no card-data columns.

## Remaining risks (accepted, documented)

1. **PostgreSQL single primary / one app instance** — no HA, read replica or failover; backup/restore is operator-owned. Financial writes serialise on an advisory lock.
2. **No period close** — controller can post backdated dates; reports are current or date-filtered, not locked-period statements.
3. **Audit anchor** — HMAC key plus DB triggers detect casual tampering; a privileged actor with app key and DB access can rewrite the chain. Export/checkpoint is future work.
4. **In-memory rate limits** — per process; trust-proxy misconfiguration can allow spoofing bypass.
5. **No MFA/SSO/password reset/self-service rotation** — admin-set invitations remain a credential-handling weakness.
6. **CSP `unsafe-inline`** — framework boot scripts; nonce-based CSP is future work.
7. **No formal pen test, SAST/DAST, or dependency license review** — review was manual + typecheck/tests/audit.
8. **No external provider/bank** — webhook adapter is a local shared-secret integration, not a certified payment integration.
9. **Single functional currency** — no FX; foreign documents rejected.

## Reporting a vulnerability

This is a demonstration deliverable, not a live service. In a real deployment, provide a security contact, a private disclosure channel, a response SLA, and rotate all secrets/revoke sessions if compromise is suspected. Do not test against production data.
