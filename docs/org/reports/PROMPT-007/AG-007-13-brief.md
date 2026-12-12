# AG-007-13: store price write vs publication race, price route hardening, rollback margin
Model: opus (pricing + concurrency). Read [review-fix-common.md](review-fix-common.md) first.
## Fix
1. S-02 Medium: `apps/backend/src/api/admin/ac/stores/[id]/prices/route.ts` checks linked/live outside any lock. Take the product publication lock (`withProductLock` / `store-launch:publication:<product>` as in `src/lib/launch/publish/publish.ts:63`) for every product in the body (sorted, to avoid deadlock), re-check linked/live inside the lock, then write. Keep the existing 409 `price_approval_required`.
2. S-06 Low (owner-default decision by lead: price writes are a person's act; region-less rows only): require a signed-in user (`requireUser`, as the switch route does) → 403 for secret API keys; remove `region_id` from the body schema (400 on unknown field if the schema is strict).
3. C-04 Low: rollback in `publish.ts` (~494-555) restores `ev.before.store.prices` without a margin check. Run `evaluateCommercial` on the restored prices; refuse with 409 `rollback_below_margin` and leave state unchanged.
## Files
prices/route.ts, src/lib/launch/publish/publish.ts (+ its unit tests), integration-tests/http/store-launch.spec.ts (add cases). Do not touch src/modules/store-launch/** (AG-007-15).
## Acceptance
- HTTP test: secret key price write → 403; region_id → 400; user write on an unlinked product → 200.
- Unit/integration test proving the price write waits for the publication lock (e.g. hold the lock, assert the write blocks or re-reads linked=true and answers 409).
- Unit test: rollback below 20 % margin → `rollback_below_margin`, nothing restored.
- Gates per common.md.
