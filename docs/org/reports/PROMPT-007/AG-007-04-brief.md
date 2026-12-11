# Agent brief: AG-007-04 (Backend: validation per store)

Status: ready to dispatch (wave 1 merged)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 2 task D of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`); the lead reads any migration personally · Permission level: C1

## Objective and context
Validation (`validation-v1`, contract section 7.1) prices a product without a store and blocks any price list. Contract section 7.2 ("Validation per store") makes a run store-specific: prices as Medusa calculates them with the store's sales channel, the store's own `override` list allowed, `price_hash` per store, eligibility per link **and** store, and the 20 % margin per store (D-032 item 1).

## Task
1. A run takes a required `store_id` (a `store_profile` ID) when started through the admin route; the run loader reads the store from `store_launch` (`findStoreByChannel` / `getStore`) and refuses an unknown store or one failing its setup check (409).
2. Price inputs: calculated prices for every variant and market of the store with `sales_channel_id` and the market's `region_id` in the context. The store's own list (type `override`, single rule `sales_channel_id = [channel]`, rows with at most a `region_id` rule) is not an "other price"; every other live list, tier, rule or automatic promotion still blocks exactly as today.
3. `price_hash` covers store, market, variant, amount, currency and VAT basis, so a change in one store never expires another store's run.
4. `latestFinishedRun(link_id, store_id)` and eligibility per link and store. A run without `store_id` is eligible for no store. Keep the existing behaviour for callers that pass no store only where tests require it, and say so in the report.
5. Margin check per store price (unchanged formula).

## Deliverables (exact paths)
`apps/backend/src/lib/validation/**`, `apps/backend/src/modules/product-validation/**`, `apps/backend/src/api/admin/ac/validation/**`, `apps/backend/integration-tests/http/validation*.spec.ts`

## Acceptance criteria
1. Two stores with different prices: each run uses its own store's price; a price change in store B expires only store B's eligibility (HTTP test).
2. The store's own list does not block; a second list on the same channel, a `sale` list, a tier or a promotion still blocks.
3. Margin below 20 % in one store fails only that store.
4. All existing validation and expiry tests stay green, adjusted only where a store is now required.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 7.1 and 7.2
- `apps/backend/src/lib/validation/run/inputs.ts`, `run/medusa.ts`, `run/hash.ts`, `src/modules/product-validation/service.ts`
- `apps/backend/src/modules/store-launch/service.ts`, `setup.ts` (`checkStore`)

## Allowed changes
Only the deliverables. A new migration in `product-validation` only if an index is needed. The lead owns `middlewares.ts`, `medusa-config.ts`, `package.json`, the contract and `src/lib/launch/types.ts`.

## Security restrictions
C1; secrets by name only; no production access, spending or external messages.

## Git instructions
Start from `main` after PR 92; push branch `claude/prompt-007-w2-d`; no PR, no merge.

## Testing requirements
`backend-worker` gate plus `test:integration:modules` and `test:integration:http` for the validation specs.

## Report
[completion-report.md](../../templates/completion-report.md) format; head SHA, gate results, needed lead-owned entries.

## Change log
- 2026-12-11 CEO (lead session, thread 3): created.
