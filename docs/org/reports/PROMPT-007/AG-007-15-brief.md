# AG-007-15: publication switch audit, monitoring setup check
Model: sonnet. Read [review-fix-common.md](review-fix-common.md) first.
## Fix
1. S-05 + C-07: `src/api/admin/ac/stores/[id]/switch/route.ts` passes the raw auth_context to the service. Pass the verified actor from `requireUser`. In `src/modules/store-launch/service.ts` (~274-293, `updateFlag` ~600-616) record who turned `publication_enabled` on/off and when: add `publication_enabled_by` (text, nullable) and `publication_enabled_at` (timestamptz, nullable) to store_profile with a new migration (add/drop, reversible). Update `apps/backend/src/lib/launch/types.ts` StoreProfile? It is lead-owned: send the lead the exact field lines instead and use a local type until merged.
2. C-06 + S-04 (monitoring part): `src/lib/monitoring/rules.ts` add a `store_misconfigured` finding for each store with live products when the store's setup check (`inspectStore`) reports problems such as `publishable_key_other_channel`.
3. C-09: `src/api/admin/ac/monitoring/route.ts` wrap in try/catch and map errors with `sendError` like the other launch routes.
## Files
src/modules/store-launch/** (model, service, migration, tests), switch/route.ts, src/lib/monitoring/**, monitoring/route.ts, integration-tests/http/store-monitoring.spec.ts and store-launch module tests.
## Acceptance
- Test: switching on records user id and time; secret key still 403.
- Test: store with a live product and a key with two channels → `store_misconfigured` finding.
- Test: a module error in monitoring → coded JSON error.
- Gates per common.md.
