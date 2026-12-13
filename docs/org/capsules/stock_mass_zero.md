---
name: stock_mass_zero
description: Supplier stock-feed guard that holds a sync zeroing most in-stock SKUs until an admin acknowledges.
---
# Capsule: stock_mass_zero
Last verified: 2d7488a3 (branch task/B130-08, fix round for IR-W2-130, unmerged). Paths are under apps/backend/ unless they start with docs/.

## Entry points and key files
- src/lib/supplier/sync/stock-guard.ts (isMassZero, holdFingerprint, guardSettings, :69@2d7488a3 massZeroGate)
- src/lib/supplier/sync/stock.ts:505@2d7488a3 gate call inside the stock apply
- src/lib/supplier/orchestrator/run.ts (stock runs collect all pages, apply once) + ports.ts/wiring.ts
- src/modules/supplier-offer/models/supplier-stock-hold.ts (table supplier_stock_hold), service.ts hold methods, migrations/Migration20261212235500.ts
- src/api/admin/ac/suppliers/stock-holds/route.ts (GET list) and [id]/route.ts (POST {decision:"acknowledge"})
- src/lib/supplier/contract.ts:116@2d7488a3 settings stock_mass_zero_threshold_bp, stock_mass_zero_min_skus; schema in src/modules/supplier/schema.ts
- docs/architecture/supplier-pipeline.md section 8 (rule text), docs/operations/observability.md (probe "held stock feed", SEV2)

## Invariants
- Held when one apply would set strictly more than threshold_bp (default 8000 = 80 %) of the supplier's in-stock SKUs (in_stock and quantity > 0) to zero AND at least min_skus (default 10). Smaller catalogues are never held.
- Held run writes nothing: each observation returns pending_review / stock_mass_zero; last known stock stays.
- Hold stores counts and a SHA-256 fingerprint of the zeroed SKU set only (no feed, no PII). At most one open/acknowledged hold per supplier (partial unique index).
- Only an admin acknowledge lets the SAME zeroing set apply on the next sync (closes applied_after_ack). A repeat of the feed never applies by itself (IR-W2-130 M1). A different set supersedes; a later complete non-mass-zero snapshot closes it superseded.
- Stock runs are gated once per whole run, never per page (IR-W2-130 H1).
- Acknowledge writes no stock; signed-in admin user only.

## Test commands
- Unit: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/lib/supplier/sync/__tests__/stock-mass-zero.unit.spec.ts src/lib/supplier/orchestrator/__tests__/orchestrator.unit.spec.ts`
- HTTP: `cd apps/backend && TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" npx jest --runInBand --forceExit integration-tests/http/supplier-stock-cost.spec.ts` (also supplier-admin, supplier-pipeline specs)

## Unmerged branches that change this module
- task/B130-08 cbf79dd + fix 2d7488a3. Overlaps sync/medusa.ts with task/B128-01-oversell-race (ae6fb118): merge carefully.

## Gotchas
- applied_repeat_feed is a legacy stored status value only (rows written before the 13 Dec decision).
- Fakes for the gate live in src/lib/supplier/sync/__tests__/fakes.ts.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
