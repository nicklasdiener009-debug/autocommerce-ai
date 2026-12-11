# Agent brief: AG-008-05 (Backend: cart and checkout counts for test orders)

Status: QUEUED (needs the measurement switch field on `store_profile` from PROMPT-007, and AG-008-03 merged)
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
`apps/backend/src/lib/analytics/read/carts*.ts` and their tests, plus one HTTP case in `integration-tests/http/measurement-carts.spec.ts`.

## Dependencies
- PROMPT-007 adds the boolean switch to `store_profile` (requested by the PROMPT-008 lead)
- AG-008-03 merged

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): queued.
