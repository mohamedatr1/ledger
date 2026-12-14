# ADR 0004 — First-party session auth with CSRF binding

**Status:** Accepted

## Context

The app needs multi-tenant login, secure sessions and no external identity dependency. Hosted auth would add a vendor and configuration surface without improving the core financial demonstration.

## Decision

- Passwords: salted scrypt (`N=16384, r=8, p=1`, 64-byte key), constant-work dummy check for unknown emails.
- Sessions: 256-bit random token, only SHA-256 hash stored; HttpOnly, SameSite=Lax cookie, 7-day expiry; new session on login; revoke on logout; active org re-validated per request.
- CSRF: per-session random token stored in DB, mirrored in a readable SameSite cookie; mutating API calls require `x-csrf-token` equal to both the cookie and the session token. Origin is checked when present.
- Server-side capability checks; role rules for owner membership changes.
- No remember-me, MFA, password reset or email verification in this delivery.

## Consequences

- No external auth dependency; testable end-to-end.
- Email-based account recovery is absent; an operator must reset a password directly (not exposed in UI).
- A compromised session token grants access until expiry/revocation; no device management.
- Production deployment must use HTTPS (secure cookies), managed secrets, a trusted proxy, and ideally MFA/SSO.
