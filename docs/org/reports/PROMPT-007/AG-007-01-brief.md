# Agent brief: AG-007-01 (Backend: store prices on product pages and carts)

Status: ready to dispatch (PR 83 and PR 85 merged, section 7.2 frozen in v1.5)
Owner: CEO

Prompt: PROMPT-007 · Task: wave 1 task A of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`) · Permission level: C1

## Objective and context
Medusa 2.23.0 passes the cart's sales channel to the price calculation when a line is added or changed, but not on product routes or when a cart is created with items ([spike](multi-store-pricing-spike.md) section 1). Without this task the product page shows the base price and the cart charges the store price. The experiment in PR 84 (`claude/multi-store-spike`, `src/lib/store-pricing/index.ts`, `src/workflows/hooks/create-cart-pricing.ts`) passed its integration test in CI run 48771537616; use it as a reference, not as code to merge.

## Task
Write, on the current feature branch, the three additions of plan section 5: a middleware that adds the publishable key's single sales channel to `req.pricingContext` on the product routes, the `createCartWorkflow.hooks.setPricingContext` handler, and a middleware that refuses any `sales_channel_id` in `POST /store/carts/:id` with 400 `sales_channel_not_allowed`. A key with more than one channel never gets a guessed channel: leave it out and log `store_price.ambiguous_key` without IDs.

## Deliverables (exact paths)
- `apps/backend/src/lib/store-pricing/index.ts` and `__tests__/store-pricing.unit.spec.ts`
- `apps/backend/src/workflows/hooks/create-cart-pricing.ts`
- `apps/backend/integration-tests/http/store-pricing.spec.ts`

## Acceptance criteria
1. Spike cases 1, 2, 3, 7, 9 and the first halves of 6 and 8 pass on real Medusa and Postgres, plus "no store price list behaves as before" and "a key with two channels gets the base price".
2. Unit tests cover: no `pricingContext` (no price requested) is left untouched; one channel is added; several channels are not; the guard passes a body without the field and refuses one with it, including `null`.
3. The existing `checkout.spec.ts` and PR 83's price check stay green.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2 and [implementation-plan.md](implementation-plan.md) section 5
- [multi-store-pricing-spike.md](multi-store-pricing-spike.md) sections 1 and 3.1
- `apps/backend/src/api/middlewares.ts`, `apps/backend/src/lib/checkout/current-price.ts`

## Interfaces / contracts to respect
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2 (v1.5); error convention in section 9.

## Allowed changes
Only the deliverables above. The lead adds the matcher entries to `apps/backend/src/api/middlewares.ts`; send the exact entries in your report.

## Must not modify
`middlewares.ts`, `medusa-config.ts`, `package.json`, the checkout start route, any migration, anything outside `apps/backend/`.

## Security restrictions
C1; secrets by name only; no production access, spending or external messages.

## Git instructions
Worktree from the lead's feature branch, Conventional Commits with `PROMPT-007`; never push.

## Dependencies
PR 83 merged (checkout price check). Wave 0 done.

## Testing requirements
The `backend-worker` gate, plus `test:integration:http` when the lead says it is your turn (fixed port).

## Restrictions
No new dependency. Report conflicts instead of working around them.

## Report
[completion-report.md](../../templates/completion-report.md) format.

## Change log
- 2026-12-11 CEO (lead session, thread 3): draft.
