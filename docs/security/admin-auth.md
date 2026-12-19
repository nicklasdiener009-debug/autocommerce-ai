# Admin authentication

Status: authoritative (B138-01, 2026-12-13; builds on B119-03 / IR-W2-105)
Owner: CEO

State of admin sign-in on Medusa 2.23.1. Code: `apps/backend/src/api/guards/admin-auth.ts`, `src/lib/auth/`, middleware entries in `src/api/middlewares.ts`. Tests: `integration-tests/http/admin-auth.spec.ts`, unit specs next to the code.

| Area | State | Evidence or limit |
|---|---|---|
| Password policy | **Added (B138-01).** 12 to 128 characters, no composition rules, refuses single-character or repeating passwords, a short common list and passwords containing the e-mail local part. Applies to `POST /auth/:actor/:provider/register`. Medusa's emailpass provider itself accepts any password. | `password-policy.unit.spec.ts`, HTTP spec. **Limit:** on `/update` (reset) Medusa's single-use token check runs first, so a weak new password is refused but burns that reset token; the user requests another. Existing passwords are not re-checked. |
| Brute force | Login, register and reset-password are limited per IP (30 per window, fail closed) and on failures per identifier+IP (10) and per identifier (50); identifiers hashed (IR-W2-72). There is no permanent account lockout (a lockout lets an attacker lock the owner out); the per-identifier counter expires. | `authIpRateLimit`, `authFailureLimit` |
| Session expiry | Bearer JWT and dashboard session cookie 8 h by default, bounded 1 to 24 h by `AUTH_JWT_TTL_HOURS`, `ADMIN_SESSION_TTL_HOURS`. | B119-03 |
| Cookie flags | HttpOnly always (tested). In production and staging Medusa sets `Secure` and `SameSite=Lax`; in development neither. Do not run production over plain http. | Medusa `resolveSessionCookieSecurity` |
| CSRF | Cookie is `SameSite=Lax` (no cross-site POST carries it), admin CORS is an allow-list (`ADMIN_CORS`, https enforced by preflight), bodies must be JSON. No CSRF token. Test: a foreign origin gets no `Access-Control-Allow-Origin`. | HTTP spec |
| Logout | `DELETE /auth/session` destroys the Redis session and clears the cookie (tested: the old cookie then gets 401). **Limit:** a bearer JWT is stateless and cannot be revoked before it expires (at most 8 h). Mitigation: deleting the user locks every route at once (`liveAdminUser`, B119-03), and the short TTL. | HTTP spec |
| Two-factor | Available: Medusa auth has MFA since 2.15.5 (TOTP and single-use recovery codes, routes under `/auth/mfa/*`), needs `AUTH_MFA_ENCRYPTION_KEY` (already in the staging env). **Not enforced by us**: each admin enables it for their own account. Enforcing it for all admins is a post-launch decision. | [verification-spike.md](../architecture/verification-spike.md) |
| API tokens | Secret API keys are full admin on core routes (no scopes in Medusa without RBAC, D-017 caution). Decision routes refuse keys, writes are audit-logged, revocation is immediate. | IR-W2-105 L2 |
| Roles | None: every admin user is full admin (fine for one owner). | IR-W2-105 Info |
| Audit | One `[admin_audit]` line per admin write, identifiers only. | B119-03 |

## Owner to-dos before launch
Also to be added to `docs/ops/owner-launch-checklist.md` section D when that file (task/B123-04) is merged.
1. Create the first admin with a passphrase of 12 or more characters from a password manager.
2. Turn on two-factor sign-in (TOTP) for every admin user in the dashboard, and keep the recovery codes offline.
3. Create no secret API keys in production except for a named job; review the key list monthly.
4. Set `AUTH_JWT_TTL_HOURS` and `ADMIN_SESSION_TTL_HOURS` only if 8 hours is wrong for you.
