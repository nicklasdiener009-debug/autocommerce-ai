# Agent brief: AG-007-02 (Backend: store_launch module and store setup)

Status: ready to dispatch (PR 85 merged, section 7.2 frozen in v1.5)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 1 task B of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`); the lead reads the migration personally · Permission level: C1

## Objective and context
Each store is a sales channel with its own publishable key, `override` price list and profile. Store prices must be written only through our service, because the Medusa admin screens were not checked for the `sales_channel_id` rule ([spike](multi-store-pricing-spike.md) section 6) and a list without its rule would apply to every store.

## Task
Create module `store_launch` with the models `store_profile`, `launch_package` and `publication_event` exactly as in section 7.2, and a migration. Service methods:
- `createStore({name, market, locales, storefront_url})`: creates the sales channel, a publishable key linked to that channel only, an active `override` price list with the single rule `sales_channel_id = [channel]`, links the channel to the existing stock location, and writes the profile with `publication_enabled = false` and `restart_required = true`. Idempotent by name; a half-finished setup is completed, never duplicated.
- `checkStore(store_id)`: refuses (409 `store_misconfigured`) when the key has another channel, the list has another rule, is not `override` or not active, or the stock location link is missing.
- `setStorePrices(store_id, prices)`: writes rows through `batchPriceListPricesWorkflow` into the store's list only; EUR, integer minor units, optional `region_id` rule, no quantity tiers.
- `setPublicationEnabled(store_id, enabled, auth_context)`: `actor_type` `user` only (403 otherwise).
- `markRestarted(store_id)`: clears `restart_required` (the lead decides in wave 3 how both processes confirm it).

No routes in this task; wave 3 adds them.

## Deliverables (exact paths)
`apps/backend/src/modules/store-launch/**` (models, migration, service, errors, `index.ts`, `__tests__/`)

## Acceptance criteria
1. Module integration tests: store creation is complete and idempotent; every `checkStore` refusal; prices land only in the store's list; an API key cannot change the switch.
2. No code path creates a price list without its rule, or of type `sale`.
3. Down migration drops only this module's tables.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2 and [implementation-plan.md](implementation-plan.md) section 5
- [multi-store-pricing-spike.md](multi-store-pricing-spike.md) sections 3 and 4.1
- `apps/backend/src/modules/lifecycle/` (style of an existing module), `apps/backend/src/scripts/seed-demo.ts` (how the demo channel, key and stock location are made)

## Interfaces / contracts to respect
[product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 1, 4, 7.2 and 9 (string IDs, no cross-module foreign keys, error convention).

## Allowed changes
Only `apps/backend/src/modules/store-launch/**`. The lead registers the module in `medusa-config.ts`; ask for it in your report.

## Must not modify
`medusa-config.ts`, `middlewares.ts`, `package.json`, other modules and their migrations, anything outside `apps/backend/`.

## Security restrictions
C1; secrets by name only; no production access, spending or external messages.

## Git instructions
Worktree from the lead's feature branch, Conventional Commits with `PROMPT-007`; never push.

## Dependencies
Wave 0 done. Runs beside AG-007-01 and AG-007-03 with separate files.

## Testing requirements
The `backend-worker` gate and `test:integration:modules`.

## Restrictions
No new dependency. Report conflicts instead of working around them.

## Report
[completion-report.md](../../templates/completion-report.md) format.

## Change log
- 2026-12-11 CEO (lead session, thread 3): draft.
