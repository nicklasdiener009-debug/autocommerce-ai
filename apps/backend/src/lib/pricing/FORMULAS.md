# Pricing, profitability and currency formulas (v1)

Status: authoritative for `src/lib/pricing/` and `src/lib/currency/` (AG-012-01)
Owner: CEO

Every formula the code in `src/lib/pricing/` and `src/lib/currency/` computes, with its rounding. Contract: [commerce-operations.md](../../../../../docs/architecture/commerce-operations.md) sections 1.4, 7.1, 7.2 and 9.1. The unit formula `contribution-v1` ([product-lifecycle.md](../../../../../docs/architecture/product-lifecycle.md) 7.1) is reused unchanged from `src/lib/validation/commercial/formula.ts`.

## 0. Arithmetic

- Money is a safe integer of minor units plus a lowercase ISO 4217 currency. Rates are basis points (`_bp`, 10000 = 100 %) or `rate_ppm`.
- All arithmetic goes through `src/lib/ops/money.ts` (`applyBp`, `divRoundHalfUp`, `divTrunc`, `divCeil`, `divFloor`, `sumMinor`). `money.ts` has no multiplication, so `int.ts` derives it exactly: `applyBp(b, 10^8, trunc) = b * 10^4` and `applyBp(a, b * 10^4, trunc) = a * b`, both computed in BigInt with no remainder. For multiplication, `b` is the factor with smaller absolute value. If the product is safe, `|b|² ≤ |a * b| ≤ Number.MAX_SAFE_INTEGER`, so scaling `b` by 10000 is safe too. Every result is checked to be a safe integer; an overflow throws `invalid_money` instead of losing precision.
- `round_half_up` means half away from zero on the magnitude (contract 1.4). `trunc` rounds toward zero, `floor` down, `ceil` up.
- No floating-point value is ever used for an amount. The unit contribution (`contribution-v1`) is computed in BigInt by the validation code.

## 1. Cost model `cost-v1`

One model per variant, store and market, in one currency. Components: `supplier_cost`, `supplier_shipping`, `payment_fee`, `fx_cost`, `packaging`, `return_allowance`, `refund_allowance`, `chargeback_allowance`, `advertising_allocation`, `other`. Each is `{amount_minor | null, currency, class, source_ref}` with `class` one of `known`, `estimated`, `allocated`, `missing`, `historical`; `amount_minor` is null exactly when the class is `missing`, and is 0 or more otherwise.

- **Mandatory**: `supplier_cost`, `supplier_shipping`, `payment_fee`. One missing gives `status: incomplete`, `total_minor: null`. It is never counted as 0.
- **Optional**: a missing optional component is not added and is listed in `not_included`.
- **Currency**: a present component in another currency than the model makes the result `incomplete` (`currency_mismatch`). Amounts are never added across currencies; convert first with `convert` (section 4).
- `total_minor = Σ amount_minor` of the selected components (exact sum). `partial_total_minor` is the same sum over what is present, shown apart and never as the total.
- **Label** (contract 2.5): `actual` only when every included component is `known` and no optional component is missing; `estimated` when any is `estimated`, `allocated` or `historical`, or when `not_included` is not empty (the total may be too low); `incomplete` otherwise.

## 2. Profitability (`profitability-v1`)

Prices are VAT-inclusive (D-021). Every formula returns an integer; a ratio whose denominator is 0 or less returns `null` (undefined), never 0.

| #    | Function                      | Formula                                                                                                                                                                                           | Rounding                                                                           |
| ---- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 2.1  | `grossSales`                  | `Σ (unit_price * quantity - discount)`, incl. VAT, after discounts, before refunds; a discount above `unit_price * quantity` is refused                                                           | exact                                                                              |
| 2.2  | `netSales`                    | `Σ round_half_up(line_gross * 10000 / (10000 + vat_bp)) - refunds_ex_vat`                                                                                                                         | half up per line (the `contribution-v1` net price formula)                         |
| 2.3  | `cogs`                        | `Σ quantity * (supplier_cost + supplier_shipping + fx_cost + packaging)`                                                                                                                          | exact; `incomplete` (null) when a mandatory part is missing or in another currency |
| 2.4  | `grossProfit`                 | `netSales - cogs`                                                                                                                                                                                 | exact                                                                              |
| 2.5  | `grossMarginBp`               | `trunc(grossProfit * 10000 / netSales)`; null if `netSales <= 0`                                                                                                                                  | trunc                                                                              |
| 2.6  | `contribution`                | `Σ order-contribution-v1 line contributions` (PROMPT-008, reused unchanged); null if any line is null                                                                                             | exact                                                                              |
| 2.6a | `contributionAfterAllowances` | `contribution - allowances - advertising`, allowances = the cost-v1 extras that order-contribution-v1 does not deduct (`fx_cost`, `packaging`, return, refund and chargeback allowances, `other`) | exact                                                                              |
| 2.7  | `contributionMarginBp`        | `trunc(contribution * 10000 / netSales)`; null if `netSales <= 0` (also used for the 2.6a figure)                                                                                                 | trunc                                                                              |
| 2.8  | `markupBp`                    | `trunc((net_price - cogs) * 10000 / cogs)`; null if `cogs <= 0`                                                                                                                                   | trunc                                                                              |
| 2.9  | `cac`                         | `round_half_up(advertising_spend / new_customers)`; null if no new customers                                                                                                                      | half up                                                                            |
| 2.10 | `roasBp`                      | `trunc(attributed_net_sales * 10000 / advertising_spend)`; null if spend is 0                                                                                                                     | trunc                                                                              |
| 2.11 | `breakEvenCac`                | `floor(contribution_before_advertising / new_customers)`; null if no new customers                                                                                                                | floor, so spending exactly this never loses money                                  |
| 2.12 | `breakEvenRoasBp`             | `ceil(net_sales * 10000 / contribution_before_advertising)`; null if the contribution before advertising is 0 or less                                                                             | ceil, so a ROAS at this value never loses money                                    |

**Margin vs markup.** Margin is a share of the net price (`(price - cost) / price`), markup a share of the cost (`(price - cost) / cost`). Net price 10000 and cost 6000 give margin 4000 bp and markup 6666 bp. They are separate functions and fields and are never interchanged.

**One number is called contribution.** `contribution` is always order-contribution-v1 (net price minus supplier cost and shipping on the order date, the line's share of the per-order payment fee, refunds without VAT). Further deductions are a separately named figure, `contribution_after_allowances`. **Contribution is not profit.** It excludes overhead, tools, salaries and income taxes. No field, label or text calls it profit. Gross profit (2.4) is the standard accounting term for net sales minus cost of goods only.

**ROAS revenue** is attributed net sales excluding VAT. Attribution itself belongs to PROMPT-008/013.

### 2.13 `productProfitability`

Per product, over its order lines. Each line carries the PROMPT-008 inputs (`OrderLineInput`, order-date `OrderLineCosts`, the line's fee share from `splitOrderFee` over the whole order, `RefundState`, settled, customer-paid shipping) and the variant's cost-v1 model for the extras.

- Each line goes through `orderLineContribution` itself, so cost on the order date, the per-order fee split, refunds, customer-paid shipping (`incomplete`) and the zero-total fee rule follow order-contribution-v1 exactly; the line results are returned unchanged in `lines`.
- `gross_sales = Σ line total`; `net_sales = Σ (round_half_up(total * 10000 / (10000 + vat_bp)) - refunds)`, null when a VAT rate or a refund check is missing.
- `cogs = Σ quantity * (unit_cost + unit_shipping)` on the order date `+ Σ quantity * (fx_cost + packaging)`.
- `contribution` = 2.6; `allowances = Σ quantity * extras`; `contribution_after_allowances` = 2.6a with the actual advertising spend; break-even CAC and ROAS use `contribution - allowances` (before advertising).
- EUR only (order-contribution-v1 is EUR-only). A cost model of another variant or currency, a line of another product, or unknown advertising makes the product `incomplete` with every derived figure null.
- An amount beyond the safe-integer range never throws: the product is `incomplete` with reason `amount_out_of_range` and every amount null (the line results are still returned).
- Label, worst first: `incomplete`, `pending` (an unsettled order, PROMPT-008 `delayed`), `estimated` (an estimated input, a non-`known` extra or a missing extra), `actual`.

### 2.14 `storeProfitability`

Sums of the products in the store currency (`net_sales`, `contribution`, `contribution_after_allowances`). One incomplete product (or one in another currency) makes the store totals null and `incomplete`; the sums over the complete products are reported separately in `complete_only` ("not complete: n of m products"). `contribution_margin_bp` = 2.7 over the totals. Label: the worst product label.

## 3. Price recommendation (`recommend-v1`)

Inputs: cost model, current VAT-inclusive price, rule set (`pricing_rule_set`, contract 7.2) and evidence (`vat_bp` with its basis, payment fee schedule, `now`, `last_change_at`, competitor and demand input).

**Unit contribution at price p** uses `contribution-v1` unchanged with `gross_price = p`, `net_cost = supplier_cost + fx_cost + packaging + return_allowance + refund_allowance + chargeback_allowance + advertising_allocation + other` (present components), `shipping_cost = supplier_shipping`, `fee_bp` and `fee_fixed` from the fee schedule:

- `net_price = round_half_up(p * 10000 / (10000 + vat_bp))`
- `payment_fee = ceil(p * fee_bp / 10000) + fee_fixed`
- `contribution = net_price - net_cost - shipping_cost - payment_fee`
- `margin_bp = trunc(contribution * 10000 / net_price)`

The payment fee depends on the price, so it is recomputed from the fee schedule at every candidate price; the cost model's `payment_fee` component is not used here. A missing fee schedule gives `fee_schedule_missing`.

**Rules.** `min_contribution_margin_bp` (default and floor 2000, D-030; a looser rule set is rejected), optional `min_price_minor` / `max_price_minor` with a required `currency` when either is set (a rule currency other than the cost model's gives `rule_currency_mismatch`), `max_change_bp` per step, `min_hours_between_changes`, `rounding`, optional `store_id` / `market` scope. `selectRuleSet` picks the most specific matching rule set (store and market, store, market, global); two of the same specificity are `rule_set_ambiguous`.

**Rounding grid** (minor units, currency exponent from the table in section 4): `none` every integer; `whole` multiples of `10^exponent`; `ends_95` and `ends_99` prices ending in .95 / .99, only for two-decimal currencies (`rounding_unsupported_for_currency` otherwise).

**Algorithm** (deterministic):

1. Invalid input (current price not a positive safe integer, rules, cost model or evidence failing their schema) → nothing proposed. Rule scope for another store or market → `rule_scope_mismatch`. Last change less than `min_hours_between_changes` before `now` → `cooldown_active`. Any missing mandatory cost, a cost in another currency or no fee schedule → `cost_incomplete` with the missing items.
2. If the current price meets the minimum margin and lies within `[min_price, max_price]` → nothing proposed (`current_price_compliant`).
3. Step window: `step = floor(current * max_change_bp / 10000)`; allowed prices `[max(1, current - step), current + step]`.
4. Raise (margin too low or below `min_price`): start at the grid point at or above `max(current + 1, min_price, L)` and walk up the grid to `min(max_price, U)`; the first price whose margin reaches the minimum is the answer if it lies inside the step window, else nothing is proposed with `change_exceeds_max_step` and `required_price_minor`. `L` is a proven lower bound: `N = ceil(10000 * (costs + fee_fixed) / (10000 - m))` and `L = ceil((2N - 1) * (10000 + vat_bp) / 20000)` is the smallest p with `net_price(p) >= N`; no price below it can reach margin m because `payment_fee >= fee_fixed`.
5. Lower (current above `max_price`): walk down the grid from the highest grid point at or below `min(max_price, U)` to `max(1, min_price, L)`; the first price that meets the minimum margin is the answer if inside the step window, else `change_exceeds_max_step`.
   `U` is a proven upper bound: `margin >= m` needs `net * (10000 - m) >= 10000 * fee >= p * fee_bp`, and half-up rounding gives `2 * net * d <= 2 * p * 10000 + d` with `d = 10000 + vat_bp`; so with `D = fee_bp * d - (10000 - m) * 10000 > 0` every compliant price satisfies `p <= (10000 - m) * d / (2 * D)`. When `D <= 0` there is no bound. This stops at once when the margin is mathematically unreachable (for example a 100 % fee).
6. No compliant grid price in the searched range (raising: from `current + 1` up to the maximum; lowering: from the maximum down to the minimum) → `min_margin_unreachable_within_price_bounds`. At most 200,000 candidates are examined → `search_limit_reached`.
7. The final price is checked with the exact formula after rounding, so rounding can never take the margin below the minimum (margin is not monotonic in the price because the fee and the VAT rounding step separately, which is why every candidate is checked).

**Output**: `current_minor`, `proposed_minor | null`, `change_bp = trunc((proposed - current) * 10000 / current)`, `reason_codes`, `cost_breakdown` (at the proposed price, or the current one when nothing is proposed), `current_margin_bp`, `estimated_margin_bp`, `required_price_minor`, `assumptions`, `confidence`, `risk`, `labels`, `approval_required: true` always.

- **Confidence**: `low` when nothing can be computed or an optional component is missing; `high` only when every included cost and the fee schedule are `known` and VAT is `confirmed`; `medium` otherwise. With D-021 test VAT the best is `medium`, and the result carries `TEST CONFIGURATION`.
- **Risk** of a proposal from `|change_bp|`: 1000 or more `high`, 300 or more `medium`, else `low`.
- **Competitor and demand** are `unavailable` unless an authorised source supplies them (schema-validated); in v1 a supplied value is recorded (`competitor_informational_only`, `demand_informational_only`) and never changes the price.

## 4. Currency (`src/lib/currency/`)

**Exponents**: EUR 2, GBP 2, SEK 2, PLN 2, CHF 2, JPY 0. Any other currency is refused (`unsupported_currency`), never given a default.

**Roles**: `supplier`, `storefront`, `settlement`, `reporting` are distinct types (`RoleMoney<R>`); `convertMoney` changes role only through a conversion.

**Rate**: `exchange_rate {base, quote, rate_ppm, source, observed_at, version}`, `rate_ppm` = quote major units per 1,000,000 base major units, a positive integer. Rates are untrusted data and are schema-validated; an invalid rate counts as missing.

**Conversion**: `out = amount * rate_ppm * 10^e_to / (10^6 * 10^e_from)`, rounded once with the policy's rounding. With `k = 6 + e_from - e_to` (4 to 8 for the table) this is `amount * rate_ppm / 10^k`. It is computed as `applyBp(amount, rate_ppm, r)` (exact division by 10^4) followed by a division by `10^(k-4)`: nested floor, ceil and trunc divisions by positive integers equal one division by their product. Half away from zero is `floor((|amount| * rate_ppm + 10^k / 2) / 10^k)` on the magnitude, then the sign is restored. Each conversion is within one minor unit of the exact value (within half a unit for `round_half_up`), which the property tests check exactly in BigInt.

**Freshness**: a rate is usable when `0 <= now - observed_at <= max_age_s` (inclusive). A rate observed in the future counts as stale. `convert` takes `now` as an explicit argument to stay pure.

**Errors**: no rate, a rate of another pair (including the inverse pair, which is never inverted) or an invalid rate → `rate_missing`; a stale rate → `rate_stale`. `selectRate` picks the newest valid rate of the exact pair (ties: the greater `version` by fixed-locale numeric collation, so `sim-10` beats `sim-9`); if that one is stale the answer is `rate_stale`, never an older or substitute rate. Same currency returns the amount unchanged with `rate_version: "identity"` and `rate_ppm: 1000000`. Every successful result also returns the `rate_ppm` and `rounding` it used.

**Round trips**: converting there and back with an exact inverse rate stays within one minor unit per conversion of the coarser currency.

## 5. Markets (`src/lib/markets/`)

Definition fields as contract 9.1 plus `configuration: "test"`. NL and DE have test configuration only (D-014, D-021): EUR, the demo shipping profile, Stripe test payments, the D-021 test VAT references, consumer policy `pending-owner-policy`, disclosure `TEST CONFIGURATION`, status `proposed`.

Status transitions without governance: `proposed -> reviewed`, `reviewed -> proposed`, `active -> paused`, `paused -> reviewed`. `active` only through `activateMarket`, from `reviewed` or `paused`, for a configured market with a valid definition, a decided consumer policy (not `pending-owner-policy`, so the NL and DE test definitions cannot activate as they are) and an idempotency key, and only on a governance `allow` for `market.activate` (`effect_mode: "live"`, risk high). The request params carry `definition_hash`, the SHA-256 of the canonical JSON of the whole definition (keys sorted at every level), so an approval binds exactly what is activated. `require_approval` and `deny` are refusals; with the default `DenyAllGovernance` nothing activates. Nothing is stored here; the wave 2 caller persists the result and then calls `governance.confirm`.
