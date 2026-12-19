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
| API tokens | Secret API keys are full admin on core routes (no scopes in Medusa without RBAC, D-017 caution). **Scoped down (B168-04):** money and stock writes (orders, payments, payment collections, fulfillments: the order-money-lock routes) refuse keys with 403 `api_key_not_allowed` unless the key id is listed in `ADMIN_MONEY_API_KEY_IDS` (default empty). Decision routes refuse keys, writes are audited, revocation is immediate. | B168-04 HTTP test |
| Roles | None: every admin user is full admin (fine for one owner). | IR-W2-105 Info |
| Audit | Every admin write, core routes included, is one identifiers-only `[admin] admin.mutation` line AND a row in the insert-only `admin_audit` table (B168-04; core writes were log-only before). Approval decisions additionally keep `decided_by`, `decided_at` and reason on the approval row. | B168-04 HTTP test |

## Four eyes with one owner (B168-04 rule)
Self-approval is always refused (`self_approval_forbidden`, governance and support drafts, marketing, post-purchase). With a single human owner this gives:
- Agent or system requests a money action (refund, price, campaign, launch): the owner decides it. Agent plus human is the two pairs of eyes; this is the normal path.
- The owner requests an approval themselves: it cannot be self-approved. Safe default: it stays pending and expires; there is no override switch. The owner either asks a second admin user (a separate person with their own login and TOTP) or performs the action directly in the dashboard, which is audited as a single human action.
- Never create a second admin account for the same person to approve their own requests: that defeats the rule and is a policy breach.

## Owner to-dos before launch
Also to be added to `docs/ops/owner-launch-checklist.md` section D when that file (task/B123-04) is merged.
1. Create the first admin with a passphrase of 12 or more characters from a password manager.
2. Turn on two-factor sign-in (TOTP) for every admin user in the dashboard, and keep the recovery codes offline.
3. Create no secret API keys in production except for a named job; review the key list monthly.
4. Leave `ADMIN_MONEY_API_KEY_IDS` empty unless a named job must refund or cancel.
5. Set `AUTH_JWT_TTL_HOURS` and `ADMIN_SESSION_TTL_HOURS` only if 8 hours is wrong for you.
