---
name: admin_audit_table
description: Insert-only admin_audit table written by the admin audit trail (B130-01).
---
# Capsule: admin_audit_table
Last verified: de2e7ad (megamerge, task/B143-01-megamerge). Paths under apps/backend/.

## Entry points and key files
- src/modules/admin-audit/{index,service}.ts, models/admin-audit.ts (module key admin_audit)
- src/modules/admin-audit/migrations/Migration20261212234728.ts (trigger refuses UPDATE and DELETE)
- src/api/admin/ac/audit.ts (writes the row next to the admin.mutation log line)

## Invariants
- Create and list only; no update or delete path exists.
- A failed table write never fails the admin request; it opens an owner exception (dedupe key admin_audit_write_failed).
- Every admin mutation route is covered (route enumeration test in src/api/admin/ac/__tests__/audit-coverage.unit.spec.ts).

## Test commands
- `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/admin-audit` (wrap with `scripts/org/quiet.sh`)
- Storage spec: src/modules/admin-audit/__tests__/storage.spec.ts

## Gotchas
- Domain records (governance audit, support cases, ledger) stay separate from this table.
- See capsule admin_authz_audit for route auth and actor recording.
