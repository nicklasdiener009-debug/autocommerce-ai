# Agent brief: AG-008-03 (Backend: order reads, report builder, admin routes)

Status: authoritative (A and B verified and merged into `claude/prompt-008-wave-1`, e25a8d3)
Owner: CEO

Prompt: PROMPT-008 · Task: wave 1 task C of the [implementation plan](implementation-plan.md) · Model: opus (`backend-worker`; order and payment reads, admin auth) · Permission level: C1

## Objective and context
This task connects the stored entries (AG-008-01) and the pure rules (AG-008-02) to real Medusa orders. It gives an admin numbers per product for one store, market and period, and lets them store a report that reads the same later.

## Task
0. **Fee basis.** `order_total` for `splitOrderFee` is what the customer paid, shipping included (the Stripe charge); line totals are the lines after discounts.
1. **Order reads** (`src/lib/analytics/read/orders.ts`): with `query.graph`, read orders of one sales channel and region, captured in the period (day boundaries in `Europe/Amsterdam`), with their lines, tax lines, adjustments and payments. Count only orders with a `captured_at` from our Stripe provider, using the same rule as `isCapturedOrder` (`src/modules/notifications/container.ts`). Output `OrderLineInput[]`.
2. **Costs as of the order date** (`src/lib/analytics/read/costs.ts`): unit cost = the newest `supplier_cost_history` row before capture for the variant's current supplier offer (a cost with VAT or not in EUR gives its reason); shipping and fee = the newest `validation_cost_input` rows before capture (read through `product_validation`'s generated list reader, no change to that module); a `measurement_entry` from `entriesAsOf` overrides the estimate and is `actual`. Output `OrderLineCosts`.
3. **Refunds**: `RefundState` from `refundsCheckedUntil` and `refundsForLines`.
4. **Report builder** (`src/lib/analytics/read/report.ts`): runs the rules per order and product and returns `ProductMeasurement[]`; `test_data` true while Stripe is in TEST mode.
5. **Routes** under `src/api/admin/ac/measurement/`: `GET products?store_id&market&from&to`, `POST entries`, `POST reports`, `GET reports/:id`. Strict request validation (zod, as in the validation routes). `POST entries` and `POST reports` accept `actor_type` `user` only; API keys get 403, using the helper pattern of `src/api/admin/ac/validation/shared.ts`.

## Deliverables (exact paths)
- `apps/backend/src/lib/analytics/read/**` with unit tests
- `apps/backend/src/api/admin/ac/measurement/**` with unit tests
- `apps/backend/integration-tests/http/measurement.spec.ts`

## Acceptance criteria (spike section 5.4)
1. A paid order counts once, also after a repeated webhook; an unpaid, failed or uncaptured one never counts (test 1).
2. Two stores and two markets never mix (test 2).
3. A later cost, shipping or VAT change does not change an older order's result (test 5).
4. Refunds `unknown` until checked, 0 after a check with no entries, and a late refund lowers the original month (test 7).
5. A secret API key cannot add an entry or store a report; stored reports contain no order or customer ID (test 12).
6. No route or test changes a price, publication status or order.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 8.1; [measurement-spike.md](measurement-spike.md) sections 1 and 3
- `apps/backend/src/lib/analytics/types.ts`, `rules/index.ts` (`orderLineContribution` needs `settled` from `isSettled`; `splitOrderFee` and `productMeasurement` throw on malformed data, so validate Medusa input first), `src/modules/commerce-analytics/index.ts` and `service.ts` (reads `entriesAsOf`, `refundsCheckedUntil`, `refundsForLines`, `storeReport`, `getReport`, `listReports`; error codes `invalid_data` 400, `report_contains_identifier` 400, `write_forbidden` 403, `report_not_found` 404)
- `apps/backend/src/lib/validation/run/medusa.ts` (how Medusa data is read), `src/api/admin/ac/validation/shared.ts`, `src/modules/notifications/container.ts`
- `apps/backend/integration-tests/http/` for the HTTP test setup

## Allowed changes
Only the deliverables above. The lead adds the matcher entries to `middlewares.ts`; send them in your report.

## Must not modify
`middlewares.ts`, `medusa-config.ts`, `package.json`, `src/lib/analytics/types.ts`, `src/lib/analytics/rules/**`, `src/modules/**`, anything outside `apps/backend/`.

## Security restrictions
C1. No customer data in responses, logs or reports beyond product, store and market. Secrets by name only; no production access, spending or external messages.

## Git instructions
Branch `task/AG-008-03-analytics-reads` from `claude/prompt-008-wave-1` (e25a8d3, or `main` once PR 94 is merged). Conventional Commits with `PROMPT-008`. Push only the task branch; never merge.

## Dependencies
AG-008-01 and AG-008-02 merged. HTTP integration tests use a fixed port: run them only when the lead says it is your turn.

## Testing requirements
`typecheck`, `lint`, `test:unit`, `test:integration:http` (when it is your turn) in `apps/backend`; Prettier check.

## Report
[completion-report.md](../../templates/completion-report.md) format, plus the `middlewares.ts` entries.

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): draft.
