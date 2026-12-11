# PROMPT-008 spike: measuring products and stores without trackers

Status: DRAFT (design spike, source reading only; nothing was run)
Owner: CEO

Question: how can we measure views, cart adds, checkouts, orders, refunds and contribution per product and store, with consent respected and without new technology or third-party trackers?

**Answer: read what the database already holds, and add one small anonymous counter later.**
- Orders, payments, cart adds and checkout starts are already stored per product and store. They need no storefront event.
- **Refunds are not recorded anywhere we can read.** An empty refund list means "unknown", not zero.
- Only product views need an event. A daily count without any visitor ID is enough, and it stays off until the owner decides.
- Contribution can be estimated per order line with `contribution-v1`. It is not an actual figure until real supplier, shipping and fee amounts exist.

Contract under study: [product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 1-4, 7.1, 7.2, 8 and 9. Related: [multi-store-pricing-spike.md](../PROMPT-007/multi-store-pricing-spike.md), [market-and-checkout-rules.md](../../../architecture/market-and-checkout-rules.md), [ADR-0001](../../../architecture/adr/ADR-0001-technology-stack.md), [ADR-0002](../../../architecture/adr/ADR-0002-architecture-style.md). Evidence: paths starting `core-flows/`, `order/`, `cart/`, `payment/`, `event-bus-redis/` are the installed `@medusajs/*` 2.23.0 packages (compiled `dist/` files). `src/` is `apps/backend/src`, `storefront/` is `apps/storefront`, `next/` is the installed Next.js 16.4.6 documentation (`dist/docs/01-app`), all at commit 5f1f1da. "Not verified" means the source does not settle it, or only a running system can.

## 1. Which numbers already exist
| Number | Record | Store and market | Usable? |
|---|---|---|---|
| Paid orders, units, revenue | `order/models/line-item.js` (`product_id`, `variant_id`, `unit_price`), `order-item.js` (`quantity`), `payment/models/payment.js` (`captured_at`) | `order.sales_channel_id`, `order.region_id` (`order/models/order.js`), copied from the cart by `core-flows/cart/workflows/complete-cart.js` | Yes |
| Cart adds | `cart/models/line-item.js` (`product_id`, `created_at`) | `cart.sales_channel_id`, `cart.region_id` | Yes, as "carts that contained the product" |
| Checkout starts | `src/modules/order-access/models/` `order_access`, one row per cart, created by `ensureOrderRef` (`service.ts`) | through the cart | Yes |
| Refunds | `payment/models/refund.js` | through the order | **No**, see 1.2 |
| Product views | none | none | **Needs an event** |
### 1.1 What these records mean
- **Cart adds are carts, not clicks.** Adding a product again raises the quantity of the existing line (`core-flows/cart/steps/get-line-item-actions.js` `getLineItemActionsStep`). Removed lines are only soft-deleted (`core-flows/line-item/steps/delete-line-items.js`), so the query must include deleted rows. One cart counts once per product, which removes duplicates without any extra work.
- **Checkout starts** are written after the cart passed validation and before the Stripe session is created (`src/api/store/ac/checkout/[cart_id]/start/route.ts` `POST`). Refused attempts leave no row. The products are read from the cart as it is now, so the product split of an unfinished checkout is `estimated`. Do not count `payment_session` rows: a replaced session is deleted for good (`payment/services/payment-module.js` `deletePaymentSession`).
- **Paid means captured.** The order row is created before payment is authorised, and removed if completion fails (`complete-cart.js`, `core-flows/order/steps/create-orders.js`). Count only orders with a `captured_at` from our Stripe provider, similar to `isCapturedOrder` (`src/modules/notifications/container.ts`).
- **Store attribution has a known gap.** Until the PROMPT-007 cart guard exists, `POST /store/carts/:id` accepts another `sales_channel_id`, so an order can be credited to the wrong store. A cart that switches market keeps only the newest region (`storefront/app/switch-market/route.ts`).
### 1.2 Refunds are invisible today
- Our provider refuses every refund: `refundPayment` (`src/modules/stripe-checkout/service.ts`) logs `payment.refund_required` and throws. Medusa then marks the refund failed and soft-deletes it (`payment-module.js` `refundPayment`).
- A refund made by hand in the Stripe dashboard never reaches us: `HANDLED_EVENT_TYPES` (`src/modules/stripe-checkout/webhook.ts`) has only four `checkout.session.*` types.
- Even a recorded refund has an amount per payment and no product. Only an order with one product line can be split without a person.
- Cancelling a paid order in Medusa also tries to refund (`core-flows/order/workflows/cancel-order.js`), so it should fail too (not verified at runtime).
### 1.3 Read records, do not listen to events
Section 8 says server events come from subscribers. That would lose numbers silently:
- `event-bus-redis/services/event-bus-redis.js` `buildEvents` defaults to `attempts: 1`, and `medusa-config.ts` removes failed jobs. One failed subscriber run loses the event for good.
- `cart.updated` carries only the cart ID, not the product (`core-flows/cart/workflows/add-to-cart.js`).

A report that reads the records can be repeated at any time, gives the same answer and needs no deduplication.

## 2. The one thing that needs an event
### 2.1 Event design
- **Names:** `product_view` and `product_cart_add`. The second exists only so that a ratio compares the same visitors (2.3).
- **Fields sent:** `event`, `product_id`, `market` (`nl` or `de`). Nothing else is accepted. The server adds `store_id` from the publishable key and `day` from its own clock.
- **Storage:** one row per store, market, product, day and event name, with a `count`. **No row per visit.**
- **Retention:** daily counts 25 months, so one year can be compared with the next (owner decision 3). There are no raw events to delete.

This is smaller than `commerce_event` in section 8. It drops `session_ref`, `cart_ref`, `order_ref`, `value_minor` and `properties`: a per-visit row with a cart or order reference can be traced to a person, and no number in section 1 needs it. **What we give up:** unique visitors, visitor paths and the source of a visit.
### 2.2 Counting correctly
- **Send from the browser, not while rendering.** `addToCartAction` calls `refresh()` (`storefront/lib/actions.ts`), which can render the product page again, so a count during rendering could count one visit twice.
- **Effects also run again** when a visitor returns to a kept page (`next/02-guides/preserving-ui-state.md`, "Effects run on every hide-to-visible transition"). Keep a list of already counted products in page memory. It stores nothing on the device and ends with a full page load.
- **Path:** browser → new storefront route → `POST /store/ac/events`. The browser never calls the backend today, because the key stays on the server (`storefront/lib/medusa/client.ts`). The route reuses `isSameOriginPost` (`storefront/lib/same-origin.ts`).
- **Duplicates:** the browser sends once and never retries. A lost request is a missing view, which is better than an invented one.
### 2.3 Views and orders come from different groups
If only consenting visitors are counted, orders still come from everyone. Orders divided by counted views would look too good. **Never show that rate.** Show `product_cart_add` per `product_view` instead, because both pass the same gate.
### 2.4 Bots and abuse
All values are GUESS defaults.
- **Rate:** 60 events per minute per client address and 600 per store, through the shared limiter (`src/lib/rate-limit`) with `failMode: "closed"`: if Redis is down, the event is dropped.
- **Daily limit:** `count` stops at 10,000 per row, and a row at the limit is shown as `incomplete`.
- **Known bots** are dropped in the storefront route with `isBot` (`next/03-api-reference/04-functions/userAgent.md`). The user agent is read, never stored or passed on.
- **Product:** it must be published in the store of the key; otherwise the event is dropped with the same 204 answer.

A determined person can still inflate the count. Views are therefore always `estimated` and never trigger anything by themselves.
### 2.5 Never stored
IP address, user agent, referrer, full URL, search text, cookie value, visitor or session ID, cart or order reference, email, name, address, payment data, exact time of a visit. Two places outside the event still touch an address. The limiter keeps a hashed address in Redis for the 60-second window (`src/lib/rate-limit/limiter.ts` `hashedKey`). A hash of an address can be guessed back, so it must be named in the privacy text. `Caddyfile.staging` switches access logs on. Whether they hold the address and user agent, and for how long, is not verified.
### 2.6 The consent gate
Three locks, all needed before the first event, also in test stores (section 8, AG8-14):
1. **Owner decision** recorded with a D-number. Without it, the event code is not built.
2. **Store switch**, off by default. While it is off, the storefront renders no sending code, and the backend writes nothing even if called directly.
3. **Visitor choice.** No answer and "no" both mean that nothing is sent. "Yes" can be withdrawn at any time. The storefront route checks the choice again on the server. Remembering the choice needs its own cookie. The shop must work the same after "no".

**Cart and checkout counts need a decision too.** Section 8 allows only order, payment and refund records before the consent decision. Counting existing cart records is a new use of data kept for shopping, so it waits for owner decision 2.

**Questions for a privacy adviser** (this document gives no legal answer):
1. Does an anonymous daily view count, with no ID and nothing stored on the device, need consent in NL and in DE?
2. May cart and checkout records kept for shopping also be used for statistics, and under what wording?
3. How long may unfinished carts with an email and address be kept? No deletion job exists in our code, and order notifications have the same open question (R-026).
4. What must the privacy notice say about the hashed address in the limiter and about access logs?
5. Must a "no" or "yes" be provable later, and for how long?

## 3. Contribution per product
### 3.1 What is known
| Part | Source | Evidence today |
|---|---|---|
| Price paid | Order line, after discounts (`adjustments`) | `verified` |
| VAT | Tax lines of the order, not today's constants | `verified` as charged, but `TEST CONFIGURATION` (D-021) |
| Supplier cost | `supplier_cost_history`: the newest row before the order. The first cost is stored too (`src/lib/supplier/sync/cost.ts` `decide`) | `supplier_reported`. It is a list price, not an invoice. A cost with VAT or not in EUR makes the line `incomplete`, as in validation |
| Shipping | `validation_cost_input`, the newest entry before the order | `assumed` |
| Payment fee | Same table, per market | `assumed`. Stripe knows the real fee (package `stripe` 23.2.0, `BalanceTransactions.d.ts`, field `fee`), but our code never reads it |
| Refunds | Nothing (1.2) | `unknown` |
| Returns handling, advertising, overhead | Nothing | Listed as not included (`NOT_INCLUDED`, `commercial/constants.ts`) |

Both cost tables are append-only, so the cost at the time of the order can be looked up later. Two gaps: how fresh the cost was on that day is overwritten (`cost_observed_at`), and the link from variant to supplier offer is only the current one. The result is therefore at most `estimated`.
### 3.2 Reusing `contribution-v1`
Reuse `contribution()` (`src/lib/validation/commercial/formula.ts`), `NOT_INCLUDED` and `VAT_LABEL`. `evaluateCommercial` does not fit: it takes the current price and the newest cost, not the values on the order date.

`contribution-v1` describes one unit sold alone. Multiplied by the quantity, it would charge the fixed payment fee for every unit. Proposal, as a new formula ID `order-contribution-v1`, one call per order line:
- `gross_price` = line total after discount; `vat_bp` = the line's tax rate; `net_cost` = unit cost × quantity.
- `shipping_cost` = entered cost × quantity. This matches validation and is the cautious choice; one parcel per order is usually cheaper.
- Payment fee = `ceil(order total × fee_bp / 10000) + fee_fixed`, **once per order**, split over the lines by value. Leftover cents go to the largest remainders. Each line passes `fee_bp = 0` and its share as `fee_fixed`. A single line with one unit then gives exactly the `contribution-v1` result, which is a test.
- Refunds are subtracted without VAT. Costs stay counted until a recovery is entered. If the customer paid for shipping, the line is `incomplete` until section 8 says how to share that income. It is EUR 0.00 today.
### 3.3 How missing values show
- A missing part is `null` with a reason code such as `refunds_not_checked` or `shipping_cost_missing`. It is **never 0**, and it makes that line's contribution `null`.
- A product total appears only when every line is complete. Otherwise the report shows "not complete: 12 of 15 order lines" and, separately, the sum of the 12.
- **Zero refunds must be proven.** An admin records "refunds checked in Stripe up to this date". Up to that date, no entry means 0. After it, refunds are `unknown`.
- Labels: `actual` only for counts, revenue and entered invoices; `estimated` when a cost is `assumed` or `supplier_reported`; `incomplete` when something is missing; `delayed` while refunds can still arrive (section 4). The figure is called contribution, never profit. Every amount carries "test data" while Stripe is in TEST mode.

## 4. Small numbers
Few orders say little about the future. With 10 orders, the normal level could be anywhere from 4.8 to 18.4; with 30, from 20.2 to 42.8; with 0, up to 3.7 (calculated, exact Poisson, 95 %). With 20 equal products and a 95 % test each, the chance that at least one looks special by luck is 64 %.

Proposed rules (`measurement-v1`; thresholds are GUESS defaults, owner decision 6):
1. **Below 30 paid, settled orders** a product shows "not enough data": counts only, no percentage, ranking, arrow or colour.
2. **Settled** means 30 days after payment, so that most withdrawals and refunds are in. Newer orders are shown as `delayed` and do not count towards the 30.
3. **"Nobody wants this"** needs 28 days on sale, in stock, at least 300 counted views and no order. With 0 of 300, the true rate is below about 1 % (95 %). Without view counting, this verdict does not exist.
4. From 30 orders the report shows the range next to the number, and says "review", never "stop" or "scale". Reviews happen on fixed dates, every 28 days. Looking daily and acting on the first good day finds luck.
5. Two stores or markets are compared only when each passes rule 1.
6. **Not noise, act at once:** a loss per sale with complete costs, an expired validation, a safety question. One order is enough for these.

No report starts an action. Publishing, price changes and spending stay human decisions (section 1.5 of the contract).

## 5. Proposal: data, routes, tests
### 5.1 Data model
Module `commerce-analytics`, pure rules in `src/lib/analytics/`.

| Table | Fields | Rules |
|---|---|---|
| `measurement_entry` | `id, kind: supplier_cost_minor\|shipping_cost_minor\|payment_fee_minor\|refund_minor\|refunds_checked_until, store_id?, order_id?, order_line_id?, value, source_note_code, entered_by, entered_at` | Append-only; a correction is a new row. An entered invoice replaces the estimate. No free text |
| `measurement_report` | `id, store_id, market, period_from, period_to, rule_version, generated_at, body` | Append-only. No order, cart or customer ID in `body` |
| `product_counter_daily` | `store_id, market, product_id, day, event, count` | Unique on the first five; one atomic add. Built only after lock 1 in 2.6 |

Orders, carts and prices are read from Medusa and never copied (contract principle 1).
### 5.2 Routes
- `GET /admin/ac/measurement/products?store_id&market&from&to`: numbers per product, each with label, coverage and reasons.
- `POST /admin/ac/measurement/entries`: add a real cost, a refund or "refunds checked"; `actor_type` `user` only, API keys get 403.
- `POST /admin/ac/measurement/reports` and `GET …/reports/:id`: store and read a fixed report.
- `POST /store/ac/events`: later, only with the three locks. Strict schema; answers 204, 400 or 429.
### 5.3 Build order
Wave 1: admin reads, entries and reports from order records. Section 8 already allows these records, and the storefront does not change. Wave 2: cart and checkout counts, after decision 2. Wave 3: view counter, after decision 1 and the adviser's answer.
### 5.4 Tests that must exist
| # | Proves |
|---|---|
| 1 | A paid order counts once, also after a repeated webhook; an unpaid or failed one never counts |
| 2 | Two stores and two markets never mix |
| 3 | Adding, raising and removing a product in one cart counts as one cart |
| 4 | One line with one unit equals `contribution-v1`; fee shares always add up to the order fee (property test) |
| 5 | A later cost, shipping or VAT change does not alter an older order's result |
| 6 | Each missing input gives `null` plus its reason, and never 0 (one case per input) |
| 7 | Refunds are `unknown` until checked, 0 after a check without entries, and a late refund lowers the original month |
| 8 | 29 settled orders show no percentage or verdict; 30 do; 20 equal random products give no "stop" or "scale" |
| 9 | With the owner switch off, or no visitor consent, no request leaves the browser and no row is written |
| 10 | Extra fields (email, cart ID, session) give 400; no table, log or report contains address or user agent |
| 11 | Returning to a page, add to cart and prefetch do not add views; known bots and floods are dropped; the daily limit shows `incomplete` |
| 12 | A secret API key cannot add an entry; reports contain no order or customer ID |
### 5.5 What section 8 must settle before it is frozen
1. Replace `commerce_event` with the daily counter, also in row 8 of section 2, or state why a row per visit is needed. Also say that PostHog, which ADR-0001 lists, stays unused, because section 8 excludes third-party analytics.
2. Server numbers are read from records, not collected by subscribers (1.3).
3. Say whether cart and checkout records count as allowed "existing records".
4. Definitions: day in `Europe/Amsterdam`, order date = capture time, store = sales channel ID or `store_profile.id`, settled = 30 days.
5. `order-contribution-v1`: shipping per unit or per parcel, customer-paid shipping, refund treatment.
6. Where the store switch lives (proposal: `store_profile`, set only with an approved `policy` approval). An approval alone does not fit, because it expires after at most 30 days (section 5.1 of the contract).
7. State 8 is per link, not per store, the same issue as state 7 in the PROMPT-007 spike. Proposal: "measured in at least one store".
8. The PROMPT-007 cart guard (1.1) must exist before numbers are compared between stores.

## 6. Decisions only the owner can make
| # | Question | Recommendation |
|---|---|---|
| 1 | Should we count product views at all? | Not yet. Start with orders and costs. Add the anonymous daily count after a privacy adviser has answered section 2.6 |
| 2 | May we count carts and started checkouts from the records the shop already keeps? | Yes for test orders made by us. For real visitors, only after the adviser's answer |
| 3 | If views are counted: who is asked, and how long are the counts kept? | Ask every visitor first and count only after "yes". Keep daily totals for 25 months |
| 4 | When are unfinished carts with an email and address deleted? | After 30 days, as long as the cart cookie lives (`storefront/lib/cookies.ts`), subject to the adviser. It needs a small deletion job; make the cart counts part of a stored report first |
| 5 | Who enters refunds and real invoices until this is automatic? | You or one named admin, once a week, including "refunds checked up to today" |
| 6 | When may a product be judged? | After 30 paid orders that are at least 30 days old; "nobody wants this" after 28 days, 300 views and no order. Losses per sale are handled at once |
| 7 | May the system stop, scale or reprice a product by itself? | No. It shows numbers and suggests a review; a person decides |
| 8 | Should refunds and fees be read from Stripe automatically later? | Yes, read-only, before real sales start. It uses the existing Stripe connection and no new service |

## 7. Not verified
Nothing was executed: no test, server or database. Open until tests run: soft-deleted cart lines through Medusa's query layer, the failed-cancel behaviour in 1.2, repeated rendering after `refresh()`, effect behaviour in our own pages, access-log content, and Stripe fee values in TEST mode. The limits and thresholds marked GUESS have no traffic data behind them. No legal source was consulted.

## Change log
- 2026-12-11 v0.1 (PROMPT-008 spike): created from source reading of this repository, Medusa 2.23.0 and the Next.js 16.4.6 documentation.
