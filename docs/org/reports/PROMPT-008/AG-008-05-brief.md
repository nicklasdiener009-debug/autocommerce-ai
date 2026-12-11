# Agent brief: AG-008-05 (Backend: cart and checkout counts for test orders)

Status: authoritative (ready; the switch field exists at PROMPT-007 commit b47a42f)
Owner: CEO

Prompt: PROMPT-008 · Task: wave 2 task D of the [implementation plan](implementation-plan.md) · Model: sonnet (`backend-worker`) · Permission level: C1

## Objective and context
D-033 (2): carts and started checkouts may be counted from existing records, only for our own test orders until a privacy adviser answers. The count is behind a per-store switch that is off by default (contract 8.1).

## Task
Under `src/lib/analytics/read/carts*`, add to the products report:
- `carts_with_product`: carts of the store that contained the product, including soft-deleted lines, one per cart
- `checkout_starts`: `order_access` rows whose cart contains the product, labelled `estimated`

Both are counted only when the store's measurement switch is on. Otherwise the fields are absent, and the report says `cart_counts_disabled`. The ratio "orders per counted view" is never shown.

## Acceptance criteria
Spike test 3: adding, raising and removing a product in one cart counts as one cart. With the switch off, no cart or order_access row is read (assert on the query port). Two stores never mix.

## Allowed changes
Only `apps/backend/src/lib/analytics/read/carts.ts` and `read/__tests__/carts*.unit.spec.ts`. Write `cartCounts({ store, product_ids, from, to }, ports)`, which returns per product `{ carts_with_product, checkout_starts, label }` or `{ disabled: "cart_counts_disabled" }`, and takes its own small ports interface for Medusa reads. Do not edit `report.ts`, `orders.ts`, `medusa.ts`, routes or any other file of AG-008-03, which is still in revision. The lead wires `cartCounts` into the report and adds the HTTP case after both are merged.

## Switch
`store_profile.measurement_cart_counts_enabled` (boolean, default false), in the `StoreProfile` type (`src/lib/launch/types.ts`), read via `getStore`. Only `StoreSetup.setMeasurementCartCountsEnabled` writes it (actor_type `user`). Read it; never write it.

## Git instructions
Branch `task/AG-008-05-cart-counts` from `origin/claude/prompt-007-wave-3` at b47a42f (wave 2 plus the field) merged with `origin/main`, no rebase. Push only the task branch; no PR, no merge.

## Testing requirements
`typecheck`, `lint`, `test:unit` (95 % line and branch coverage of `carts.ts`), prettier check.

## Dependencies
PROMPT-007 commit b47a42f. Wiring into the report waits for AG-008-03.

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): queued.
