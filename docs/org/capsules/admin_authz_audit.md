---
name: admin_authz_audit
description: Admin route auth, actor recording, audit trail, governance.
---
# Capsule: admin_authz_audit
Last verified: 33cb9017 (PR 120 head, branch claude/prompt-009-015-wave-2c). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/api/middlewares.ts (single wiring place for guards and body limits; ADMIN_AC_PATH authenticate)
- src/api/admin/ac/live-actor.ts (actorOf + existing-user check)
- src/api/admin/ac/governance/{shared.ts,audit/route.ts}
- src/modules/governance/

## Invariants
- Every /admin/ac route requires authentication; new routes must be covered by a middlewares.ts matcher.
- Routes that record the actor use live-actor.ts: a deleted user token gets 403; API keys pass.
- Audit rows are append-only and name the actor; never log secrets.
- Admin GETs of customer personal data (SENSITIVE_READ_PATHS in src/api/admin/ac/audit.ts: privacy requests, exports, dispute evidence) write the same record as `admin.sensitive_read` (B156-02); a new GET route reading e-mail/addresses must be listed (sensitive-read-audit.unit.spec.ts).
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
