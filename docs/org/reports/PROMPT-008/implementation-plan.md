# PROMPT-008 measurement: implementation plan

Status: approved (owner, 2026-12-11, D-033)
Owner: CEO (lead session)

This plan covers lifecycle state 8: numbers per product and store, so that a person can review what sells and what it earns. It builds on the [measurement spike](measurement-spike.md), which holds the evidence for every claim below; this plan does not repeat it. The rules in [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 8 are still a draft and win once frozen.

PROMPT-006 (PR 85) is merged, so wave 1 can reuse `contribution-v1` from `src/lib/validation/commercial/`. Nothing collects visitor data before the owner decides on consent (P8-01 to P8-03).

## 1. Outcome
An admin can ask, for one store, one market and a period: how many paid orders, units and revenue each product had, what it contributed per order line, and how sure that number is. Every number carries `actual`, `estimated`, `incomplete` or `delayed`, and a reason when something is missing. A stored report can be read again later with the same result. Nothing in this stage publishes, reprices, stops or scales a product, or spends money.

## 2. Owner decisions (all recommendations accepted, 2026-12-11)
Recommendations are the spike's (section 6). The owner accepted all eight on 2026-12-11. They are recorded as D-033; the frozen rules are in contract section 8.1.

| ID | Question | Recommendation | If accepted |
|---|---|---|---|
| P8-01 | Should we count product views at all? | Not yet. Start with orders and costs; add the anonymous daily count only after a privacy adviser answers spike section 2.6 | Wave 3 is not built. The "nobody wants this" verdict (P8-06) does not exist until then |
| P8-02 | May we count carts and started checkouts from records the shop already keeps? | Yes for test orders we make ourselves; for real visitors only after the adviser's answer | Wave 2 is built but stays off for real visitors behind the store switch |
| P8-03 | If views are counted: who is asked, and how long are counts kept? | Ask every visitor first, count only after "yes"; keep daily totals 25 months | Fixes the consent design and retention for wave 3 |
| P8-04 | When are unfinished carts with an email and address deleted? | After 30 days (the cart cookie's lifetime), subject to the adviser; store cart counts in a report first | Adds a small deletion job in wave 2. Needs its own review because it deletes data |
| P8-05 | Who enters refunds and real invoices until this is automatic? | The owner or one named admin, weekly, including "refunds checked up to today" | Without it every contribution stays `incomplete` (refunds `unknown`) |
| P8-06 | When may a product be judged? | After 30 paid orders at least 30 days old; "nobody wants this" after 28 days, 300 views, no order; a loss per sale at once | Sets `measurement-v1` thresholds. All are GUESS defaults without traffic data |
| P8-07 | May the system stop, scale or reprice a product by itself? | No. It shows numbers and suggests a review; a person decides | Confirms contract section 1.5. No action routes are built |
| P8-08 | Should refunds and fees be read from Stripe automatically later? | Yes, read-only, before real sales start, through the existing Stripe connection | Adds wave 4. Until then refunds and fees are entered by hand (P8-05) |

A privacy adviser, not this plan, answers the five legal questions in spike section 2.6. No legal source was consulted.

## 3. Contract changes to freeze section 8
These come from spike section 5.5. They are written into contract section 8.1 (v1.6).
1. Replace `commerce_event` (a row per visit with `session_ref`) by the daily counter `product_counter_daily`; also in row 8 of section 2. State that PostHog, listed in ADR-0001, stays unused.
2. Server numbers are read from Medusa records when a report runs, not collected by subscribers. One failed Redis subscriber run loses an event for good.
3. Cart and checkout records count as allowed "existing records" only as P8-02 says.
4. Definitions: day in `Europe/Amsterdam`; order date = payment capture time; store = `store_profile.id`, one-to-one with `sales_channel_id`, which stands in until `store_profile` exists; settled = 30 days after capture.
5. `order-contribution-v1` (section 5 below): shipping per unit, customer-paid shipping makes the line `incomplete`, refunds subtracted without VAT.
6. The store switch for wave 2 and 3 is a field on `store_profile` (module `store_launch`, PROMPT-007), added by the PROMPT-007 owner of that model when wave 2 starts, set only with an approved `policy` approval. An approval alone does not fit, because it expires after 30 days.
7. State 8 is per link: "measured in at least one store", matching the PROMPT-007 decision for state 7.
8. Numbers are not compared between stores until the PROMPT-007 cart guard exists (spike 1.1).

## 4. What is counted (`measurement-v1`)
| Number | Source | Label | Wave |
|---|---|---|---|
| Paid orders, units, revenue | Order lines with a `captured_at` from our Stripe provider | `actual` (test data while Stripe is in TEST mode) | 1 |
| Contribution per order line | `order-contribution-v1` over order, cost history and entered costs | `estimated` at best | 1 |
| Refunds | Entries from P8-05; later Stripe (P8-08) | `unknown` after the last "refunds checked" date | 1, 4 |
| Carts that contained a product | Cart lines, soft-deleted rows included, one per cart | `actual` | 2 |
| Checkout starts | `order_access` rows | `estimated` product split | 2 |
| Product views and cart adds | `product_counter_daily` | always `estimated` | 3 |

Small-number rules from spike section 4 apply to every report: below 30 settled orders a product shows counts only; from 30 the report shows the range and says "review"; reviews every 28 days; two stores or markets are compared only when each has 30. A loss per sale with complete costs, an expired validation or a safety question is shown at once, from one order.

## 5. Contribution per order line (`order-contribution-v1`)
One call to `contribution()` from `contribution-v1` per order line, integer minor units:

    gross_price   = line total after discounts
    vat_bp        = the line's charged tax rate (not today's constants)
    net_cost      = supplier cost on the order date x quantity    (supplier_cost_history, newest row before capture)
    shipping_cost = entered cost on the order date x quantity     (validation_cost_input)
    order_fee     = ceil(order total x fee_bp / 10000) + fee_fixed, once per order
    fee share     = order_fee split over the lines by value, leftover cents to the largest remainders;
                    each line passes fee_bp = 0 and its share as fee_fixed
    refunds       = entered refunds without VAT, subtracted from the month of the order

A missing input is `null` with a reason code (`refunds_not_checked`, `shipping_cost_missing`, `cost_includes_vat`, `cost_not_eur`, ...) and makes the line's contribution `null`, never 0. A product total appears only when every line is complete; otherwise the report shows "not complete: 12 of 15 order lines" and the sum of the complete ones separately. The figure is called contribution, never profit, and lists `NOT_INCLUDED`.

## 6. Design
- **Module `commerce_analytics`** in `src/modules/commerce-analytics/`: `measurement_entry` and `measurement_report` as in spike section 5.1, both append-only. A correction is a new row. No free text, no order, cart or customer ID in a report body.
- **Pure rules in `src/lib/analytics/`**: order-line contribution, fee split, labels, small-number rules. Inputs in, results out, no database or network.
- **Reads, not copies.** Orders, carts, prices and costs are read from Medusa and the existing modules when a report runs (contract principle 1).
- **Admin routes only** under `/admin/ac/measurement`: `GET products`, `POST entries`, `POST reports`, `GET reports/:id`. Entries follow the approval rule: signed-in user only, API keys get 403.
- **Storefront unchanged** in waves 1 and 2. `POST /store/ac/events` exists only in wave 3, after its three locks (spike 2.6).
- **No new technology.** No PostHog, no third-party script, no new service.

## 7. Waves
At most three workers at once; each file has one owner. The lead owns `product-lifecycle.md`, the decision register, `medusa-config.ts`, `middlewares.ts`, `.env.example` and `package.json`.

| Wave | Task | Owner | Files | Starts when |
|---|---|---|---|---|
| 0 | Freeze section 8 (section 3), record decisions, shared types | Lead | contract, decision register, `src/lib/analytics/types.ts` | Done 2026-12-11 (D-033, contract v1.6) |
| 1 | A: module, migration, service | backend-worker | `src/modules/commerce-analytics/**` | Wave 0 |
| 1 | B: `order-contribution-v1`, fee split, labels, small-number rules, property tests | backend-worker | `src/lib/analytics/rules/**` | Wave 0 |
| 1 | C: order reads, report builder, admin routes | backend-worker | `src/lib/analytics/read/**`, `src/api/admin/ac/measurement/**` | A and B merged |
| 2 | D: cart and checkout counts, store switch check | backend-worker | `src/lib/analytics/read/carts*` | P8-02 accepted; PROMPT-007 store record |
| 2 | E: unfinished-cart deletion job | backend-worker | `src/jobs/cart-retention.ts` | P8-04 accepted; separate review |
| 3 | F: view counter, consent banner, storefront route | backend-worker, frontend-worker | `POST /store/ac/events`, `apps/storefront/**` | P8-01 yes and the adviser's answer |
| 4 | G: read refunds and fees from Stripe | backend-worker | `src/modules/stripe-checkout/**` (read-only calls) | P8-08 accepted |
| last | Independent security and code review, stage report | reviewers who wrote none of it | `docs/org/reports/PROMPT-008/**` | Each wave |

One PR per wave. Waves 2 to 4 may never start, depending on the owner's answers; wave 1 is useful alone.

## 8. Tests that must exist
The twelve tests in spike section 5.4, mapped to waves: 1, 2, 4, 5, 6, 7, 8 and 12 in wave 1; 3 in wave 2; 9, 10 and 11 in wave 3. In addition:
- Fee shares always add up to the order fee, and one line with one unit equals `contribution-v1` exactly (property tests).
- A report stored today and read next month gives the same body, even after new costs are entered.
- No test or report changes a price, publication status or order.

## 9. Risks
- **Most numbers stay `incomplete` at first.** Refunds are invisible in our code today (spike 1.2), so contribution needs the weekly "refunds checked" entry. That is intended, but manual.
- **Store attribution can be wrong** until the PROMPT-007 cart guard exists. Reports are per store, but must not be compared between stores before then.
- **All thresholds are GUESS defaults.** With few orders the report shows counts only, which is the honest answer.
- **Rollback.** Revert the wave's merge commit. The down migration drops `measurement_entry`, so check for entered costs and refunds first.

## Change log
- 2026-12-11 CEO (lead session, PROMPT-008 thread 4): first draft for owner decision.
- 2026-12-11 CEO (lead session, PROMPT-008 thread 4): owner accepted P8-01 to P8-08 as recommended.
- 2026-12-11 CEO (PROMPT-008 thread): wave 0 done: D-033, contract section 8.1 (v1.6), `src/lib/analytics/types.ts`. Shared fixtures dropped: each wave 1 task keeps its own.
