# Agent brief: AG-008-02 (Backend: `order-contribution-v1` and `measurement-v1` rules)

Status: authoritative (ready to dispatch; wave 0 done in PR 88)
Owner: CEO

Prompt: PROMPT-008 · Task: wave 1 task B of the [implementation plan](implementation-plan.md) · Model: opus (`backend-worker`; money calculation) · Permission level: C1

## Objective and context
Reports must show what each order line contributed, and how sure that number is, without ever turning "unknown" into 0. This task writes the pure rules: inputs in, results out, no database, network or clock. It reuses `contribution()` from `contribution-v1` (`src/lib/validation/commercial/formula.ts`) and does not change it.

## Task
Write, under `src/lib/analytics/rules/`:
1. `splitOrderFee(order_total, fee_bp, fee_fixed, line_totals)`: `ceil(order_total × fee_bp / 10000) + fee_fixed`, split over the lines in proportion to their totals; leftover cents go to the largest remainders, ties by line order. BigInt only.
2. `orderLineContribution(line: OrderLineInput, costs: OrderLineCosts, fee_share, refunds: RefundState)`: one `contribution()` call with `gross_price` = line total, `vat_bp` = the line's rate, `net_cost` = unit cost × quantity, `shipping_cost` = unit shipping × quantity, `fee_bp = 0`, `fee_fixed` = the fee share; then subtract refunds (already without VAT). Any missing input gives `contribution: null` with its `MissingReason`, never 0. Customer-paid shipping is a caller flag that gives `customer_paid_shipping`. Returns `OrderLineResult`.
3. `labelFor(...)`: `actual` only for counts, revenue and entered invoices; `estimated` when a cost is `assumed` or `supplier_reported`; `incomplete` when anything is missing; `delayed` while the order is not settled.
4. `productMeasurement(lines, results, now)`: builds `ProductMeasurement`. Settled = captured at least `settle_days` before `now`. `contribution_total` only when every line is complete; otherwise the complete-lines sum and the counts. `verdict`: `loss_per_sale` as soon as one complete line has a negative contribution; otherwise `not_enough_data` below `min_settled_orders` settled orders, else `review`. Never "stop", "scale" or a percentage below the threshold.
5. `poissonRange(n)`: exact 95 % Poisson interval for `n` orders, for display from 30 orders. Check against the spike: 10 → 4.8 to 18.4, 30 → 20.2 to 42.8, 0 → 0 to 3.7.

## Deliverables (exact paths)
- `apps/backend/src/lib/analytics/rules/index.ts` and one file per rule
- `apps/backend/src/lib/analytics/rules/__tests__/*.unit.spec.ts`, including property tests with `fast-check` (already a dev dependency)

## Acceptance criteria
1. One line with one unit and no refund equals `contribution()` from `contribution-v1` exactly, for the same inputs (property test).
2. Fee shares always add up to the order fee, are never negative, and do not depend on line order beyond the documented tie rule (property test).
3. Each missing input gives `null` plus its own reason, one case per `MissingReason`, and never 0.
4. Refunds `unknown` make the line `incomplete`; refunds checked with no entry give 0; a refund lowers the contribution by exactly its amount.
5. 29 settled orders give `not_enough_data` with no range; 30 give `review` and a range; one negative complete line gives `loss_per_sale` from one order.
6. Amounts stay integer decimal strings; nothing uses floating-point money. `poissonRange` may use `number`, because it is not money.

## Context (read only these)
- [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 8.1
- [measurement-spike.md](measurement-spike.md) sections 3 and 4
- `apps/backend/src/lib/analytics/types.ts`
- `apps/backend/src/lib/validation/commercial/formula.ts`, `constants.ts` (`NOT_INCLUDED`)

## Interfaces / contracts to respect
Types from `src/lib/analytics/types.ts` only. If one is wrong, report the exact change. Do not edit it.

## Allowed changes
Only `apps/backend/src/lib/analytics/rules/**`.

## Must not modify
`src/lib/analytics/types.ts`, `src/lib/validation/**`, any module, route, migration or config, anything outside `apps/backend/`.

## Security restrictions
C1. Pure code: no I/O, no clock (`now` is passed in), no logging of amounts with identifiers.

## Git instructions
Branch `task/AG-008-02-analytics-rules` from `claude/prompt-008-measurement-plan` (or from `main` once PR 88 is merged). Conventional Commits with `PROMPT-008`. Push only the task branch; never push `main`, never merge.

## Dependencies
Wave 0 (PR 88). Independent of AG-008-01.

## Testing requirements
`pnpm --dir apps/backend run typecheck`, `lint`, `test:unit`; Prettier check on the changed files. Line and branch coverage of `src/lib/analytics/rules/**` at least 95 %, with real assertions.

## Restrictions
No new dependency. Report conflicts instead of working around them.

## Report
[completion-report.md](../../templates/completion-report.md) format, with the coverage numbers.

## Change log
- 2026-12-11 CEO (PROMPT-008 thread): created.
