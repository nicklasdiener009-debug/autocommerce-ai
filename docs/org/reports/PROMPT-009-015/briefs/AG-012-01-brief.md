# AG-012-01 brief: pricing, profitability, currency and market rules (pure)

Status: authoritative
Owner: CEO

Stages PROMPT-012 and PROMPT-014 (owner prompt sections 53-56, 80, 81). Common rules: [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Risk: medium (pure money arithmetic; no storage). Reviewer: Sonnet review plus property tests. Checklist rows: P012-01..P012-03, P014-01, P014-02.

## Goal
Correct, documented, property-tested money logic that later packages build on: a versioned cost model, profitability formulas that never confuse margin, markup and profit, deterministic price recommendations within owner rules, and currency conversion that never uses a stale rate.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) sections 1-3, 7.1, 7.2, 9.1, 11; `contribution-v1` and `order-contribution-v1` in [product-lifecycle.md](../../../../architecture/product-lifecycle.md) 7.1 and 8.1 (reuse, never change; import from `src/lib/validation/commercial` where the function exists). D-030 minimum margin 20 %.

## Owned paths
`apps/backend/src/lib/pricing/` (`cost-model.ts`, `profitability.ts`, `rules.ts`, `recommend.ts`, `FORMULAS.md` documenting every formula and its rounding), `apps/backend/src/lib/currency/` (`rates.ts`, `convert.ts`, `exponents.ts`), `apps/backend/src/lib/markets/` (`definitions.ts` with NL and DE test configuration, activation guard), tests beside them. No module, no migration, no route, no wiring commit.

## Deliverables
1. Cost model `cost-v1` with component classes; missing mandatory component gives `incomplete`, never 0.
2. All functions in 7.1 with formulas in `FORMULAS.md`; margin and markup distinct; contribution never labelled profit; integer arithmetic only through `src/lib/ops/money.ts`.
3. Rule sets and `recommendPrice` as 7.2 (rounding modes `ends_95`, `ends_99`, `whole`, `none`; never rounds below the minimum margin; respects min/max price and max change per step; competitor input `unavailable` unless supplied). Every recommendation has `approval_required: true`.
4. Currency as 9.1: integer `rate_ppm`, conversion with stated rounding, `rate_stale` and `rate_missing` errors, currency roles typed apart, exponent table. Market definitions with `status` and a guard that refuses activation outside governance.
5. Property tests (fast-check): money stays integer, recommendations satisfy every rule, conversion round trips stay within one minor unit per conversion, stale rates always refused, margin ≥ minimum after rounding. Target 100 % lines and 95 % branches for these folders.

## Out of scope
Storage, proposals, applying prices, competitor data sources, exchange-rate sources (all wave 2).

## Base
Branch `task/AG-012-01-pricing-currency` from `claude/prompt-009-015-phase-zero` (head named in the lead's message).
