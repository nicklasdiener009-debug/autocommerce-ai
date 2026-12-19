---
name: admin_authz_audit
description: Admin route auth, actor recording, audit trail, governance.
---
# Capsule: admin_authz_audit
Last verified: B168-04b + IR-W2-221 fix (task/B168-04-admin-hardening). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/api/middlewares.ts (single wiring place for guards and body limits; ADMIN_AC_PATH authenticate)
- src/api/admin/ac/live-actor.ts (actorOf + existing-user check)
- src/api/admin/ac/governance/{shared.ts,audit/route.ts}
- src/modules/governance/
- src/lib/governance/self-confirm.ts (single-owner rules: cooling-off, 15-min delay, phrases) and src/api/admin/ac/self-confirm.ts (step-up behind the login limiters auth_ip + auth_fail_identifier[_ip] from api/guards/public-abuse.ts, SELF_CONFIRM audit rows incl. step_up_failed)

## Invariants
- Every /admin/ac route requires authentication; new routes must be covered by a middlewares.ts matcher.
- Routes that record the actor use live-actor.ts: a deleted user token gets 403; API keys pass.
- Audit rows are append-only and name the actor; never log secrets. Route and path ids are capped at 200 chars (AUDIT_FIELD_MAX).
- One-click self-approval is always refused; the requester self-confirms only via cooling-off plus step-up (reason `self_confirmed`, reserved). Autonomy above 0 and real budgets with decision_ref are pending changes (202) confirmed after 15 min with phrase + password (docs/security/admin-auth.md).
- API keys: refused on money/price/stock writes (allow-list ADMIN_MONEY_API_KEY_IDS) and on all identity writes (invites, users, api-keys).
- Admin authz tests per route family: B122-04 (opus).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/api/admin/ac/__tests__` (path under apps/backend)
- Scope: src/api/admin/ac/__tests__ src/api/__tests__
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Admin auth B119-03 and IR-105; B122-04 authz review.

## Gotchas
- Adding a route without a test in the authz matrix is a review finding.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
