---
name: stock_mass_zero
description: Supplier stock mass-zero guard: holds a feed that would zero many in-stock SKUs.
---
# Capsule: stock_mass_zero
Last verified: de2e7ad (megamerge, task/B143-01-megamerge). Paths under apps/backend/.

## Entry points and key files
- src/lib/supplier/sync/stock-guard.ts (isMassZero, holdFingerprint, guardSettings, massZeroGate)
- src/lib/supplier/sync/{stock,ports,batch}.ts (gate runs once per stock apply, after all pages)
- src/modules/supplier-offer/models/supplier-stock-hold.ts, migration Migration20261212235500.ts
- src/api/admin/ac/suppliers/stock-holds/route.ts and [id]/route.ts (list, acknowledge)

## Invariants
- Mass zero = zero >= min_skus and zero*10000 > threshold_bp*previous in-stock count (strict).
- A held feed is released only by an admin acknowledgement; the same fingerprint on later runs stays held (decision 00:03Z 13 Dec, IR-W2-130).
- Settings default from supplier mapping stock_mass_zero_threshold_bp and stock_mass_zero_min_skus.

## Test commands
- `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/lib/supplier/sync` (wrap with `scripts/org/quiet.sh`)
- Spec: src/lib/supplier/sync/__tests__/stock-mass-zero.unit.spec.ts

## Gotchas
- The ack route must await the async requireUser (fixed in B143-01).
