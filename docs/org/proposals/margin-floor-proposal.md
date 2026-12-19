# Proposal: margin and price-floor rule (B122-06)

Status: decided 2026-12-12 (coordinator, 23:49Z) and implemented by B130-06; see "Decision and implementation" below
Owner: CEO

Source: [B119-06 catalogue quality report](../reports/PROMPT-009-015/) finding that no price-floor or margin rule exists in catalogue import or product validation, and decision D-043 (store carts refuse every promotion until a margin-floor rule is designed). No code is changed by this document.

## What exists today

- D-030: validation requires at least 20 % contribution margin on the price excluding VAT; 20 to 30 % passes with a warning (`D030_MIN_CONTRIBUTION_MARGIN_BP = 2000`, `apps/backend/src/lib/pricing/rules.ts`).
- Owner rule P7 and AG-007-20: a store sells a product only at its approved store price; `below_store_price` (409) at checkout start (`lib/store-pricing/price-floor.ts`).
- D-043: every promotion is refused in store carts.
- Gap: catalogue import and the seed data carry no cost field, so a margin cannot be checked at import; and nothing says what happens on a breach outside validation.

## Proposed default

1. **Floor.** One global minimum contribution margin of 2000 bp (20 %) of the net price (ex VAT) for every category, as D-030. Contribution uses the existing `cost-v1` components (supplier cost, supplier shipping, payment fee, return and refund allowances). The floor price for a variant is the smallest price whose margin is at least the floor.
2. **Per category.** No category override by default. The owner may later set `min_margin_bp` per category (for example a lower value for low-ticket accessories), never below 1500 bp, never without an owner decision recorded in the register. Until then the global value applies to all.
3. **Warning band.** 2000 to 2999 bp passes with a warning (D-030). Below 2000 bp is a breach.
4. **Missing cost.** A variant with a `missing` mandatory cost component has an unknown margin: it counts as a breach for publishing and promotions (never assumed fine, never 0).

## Behaviour on breach

| Where | Behaviour |
|---|---|
| Product validation / publish | Blocked with reason `margin_below_minimum` or `cost_data_missing`. No auto promotion. |
| Price recommendation | A proposal below the floor is never produced; the floor price is the lower bound. Approval stays required. |
| Supplier cost rise on a live product | Existing alert `margin_below_minimum` (severity high). No automatic price change, no automatic unpublish; admin decides. |
| Promotion in a store cart | Replace the D-043 blanket refusal by a per-line check: allowed only if every line's net unit price after the promotion is at least its floor price (the P7 approved store price stays the lower bound: no discount below it). Shipping discounts stay refused. Otherwise 409 `below_store_price` as today. |
| Checkout start | Unchanged (`below_store_price`); the floor check is a second condition next to the P7 price. |

## Open points for the decider

- Is 20 % a floor on the contribution margin (after fees and allowances) or on the gross margin? This proposal assumes contribution, as D-030.
- Should promotions be re-enabled at all before the first store is live? Keeping D-043 as is costs nothing and is the safe default; the promotion row above only applies if promotions are wanted.
- Per-category overrides: leave empty at launch (recommended).

## Implementation sketch (not started)

Reuse `D030_MIN_CONTRIBUTION_MARGIN_BP` and `recommendPrice`; add a `floorPriceMinor(costModel, ruleSet)` helper, call it from validation and `guards/promotion-price-floor.ts`. Property tests: rounding never lowers margin below the floor; a promotion never passes below it. Estimated one worker brief, opus review (money).

## Decision and implementation (B130-06)

Decided 2026-12-12 (coordinator): 20 % contribution floor as D-030 (config constant), no category overrides at launch, a missing cost counts as a breach (not sellable, visible owner exception), D-043 promotion ban unchanged. The promotion row above is therefore not implemented.

| Where | Code | Behaviour |
|---|---|---|
| Constant | `apps/backend/src/lib/pricing/margin-floor.ts` | `MARGIN_FLOOR_BP` = `D030_MIN_CONTRIBUTION_MARGIN_BP` (2000); the validation fail threshold derives from it; a rule set may only be stricter. |
| Pricing proposals | `modules/pricing/rules.ts` (unchanged) | Rule sets below 2000 bp are refused; proposals below the rule minimum or with unknown margin are refused. |
| Publish (launch package and acceptance) | `lib/launch/publish/package.ts` | Below 2000 bp: `margin_below_threshold`; missing cost: `margin_unknown` and `cost_data_missing`; either keeps the product unpublishable. |
| Checkout start | `workflows/pricing/checkout-margin.ts`, `lib/store-pricing/margin-floor.ts` | In a store cart each line's net unit price after promotions (rounded down) must keep the floor on the store's cost data (supplier offer, cost profile, fee schedule, D-021 test VAT); missing or unusable cost refuses too. Customer sees the same 409 `below_store_price`; the owner gets one high `price_changed` exception per store, variant and reason (`cost_data_missing` or `margin_below_minimum`). |

Not covered: carts outside store channels keep only the P7 `undercuts_store` check (no store cost profile applies there).
