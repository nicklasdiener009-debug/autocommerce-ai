---
name: admin_audit_table
description: Durable insert-only admin_audit table written for every /admin/ac mutation.
---
# Capsule: admin_audit_table
Last verified: 5e4dd594 (branch task/B130-01 on B128-03 7bb4ea5, unmerged). Paths are under apps/backend/.

## Entry points and key files
- src/api/admin/ac/audit.ts adminMutationAudit (log line admin.mutation, B128-03); :113@5e4dd594 persistAudit (B130-01), called at :94 on response finish
- src/modules/admin-audit/ (module key admin_audit; models/admin-audit.ts, service.ts, migrations/Migration20261212234728.ts)
- medusa-config.ts module registration (resolve ./src/modules/admin-audit)
- Wiring: registered once on ADMIN_AC_PATH in src/api/middlewares.ts (see capsule admin_authz_audit)

## Invariants
- One row per POST/PUT/PATCH/DELETE under /admin/ac (AUDITED_METHODS), written when the response finishes, whatever the status.
- Row holds actor type/id, method, route pattern (dots, e.g. admin.ac.suppliers.:id.sync), path ids, store_id, HTTP status, occurred_at. Never body, query values (other than store_id), headers or tokens.
- Insert only: DB triggers admin_audit_insert_only (before update/delete, per row) and admin_audit_no_truncate (before truncate) raise an exception. Do not add update/delete code paths; retention needs an owner decision and a migration.
- The write never fails or delays the admin request; on failure an owner exception opens (subject_type admin_audit, dedupe_key admin_audit_write_failed). The log line remains the fallback record.
- New admin mutation routes are covered by construction; the route enumeration test (__tests__/audit-coverage.unit.spec.ts) fails if one is not.
- Indexes: occurred_at; (actor_id, occurred_at).

## Test commands
- Unit: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/api/admin/ac/__tests__/audit-persist.unit.spec.ts src/api/admin/ac/__tests__/audit-coverage.unit.spec.ts`
- Module (real DB): `cd apps/backend && TEST_TYPE=integration:modules NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/admin-audit/__tests__/storage.spec.ts`
- After the container restarts: `service postgresql start; redis-server --daemonize yes`.

## Unmerged branches that change this module
- task/B128-03 (log line + coverage test), task/B130-01 5e4dd594 (table). Migration must run before deploy (db:migrate).

## Gotchas
- persistAudit is fire-and-forget (void): the request never waits for it.
- DELETE and TRUNCATE are refused by the triggers (storage.spec.ts asserts it); test cleanup cannot use them.
- No admin read route on this branch; read the table directly.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
