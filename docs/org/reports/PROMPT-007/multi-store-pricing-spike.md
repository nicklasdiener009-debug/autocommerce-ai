# PROMPT-007 spike: several stores with their own prices on one Medusa store

Status: DRAFT (design spike, source reading only; nothing was run)
Owner: CEO

Question: can one Medusa store serve several storefronts (sales channels) with a different selling price per store, without new technology?

**Answer: yes, with three small additions of our own.** Medusa 2.23.0 already passes the sales channel to the price calculation when an item is added to a cart, but not when a product page is read. Without our additions the product page shows the base price and the cart charges the store price.

Contract under study: [product-lifecycle.md](../../../architecture/product-lifecycle.md) sections 2, 4, 5.1, 7.1 and 7.2. Market rules: [market-and-checkout-rules.md](../../../architecture/market-and-checkout-rules.md).

Evidence: paths starting `medusa/`, `core-flows/`, `pricing/`, `product/`, `region/`, `link-modules/`, `utils/`, `framework/` are the installed `@medusajs/*` 2.23.0 packages (compiled `dist/` files). Paths starting `src/` are in `apps/backend`, at commit 0269992. "Not verified" means the source does not settle it, or only a running system can.

## 1. What reaches the price calculation

`pricing/dist/repositories/pricing.js` `PricingRepository.calculatePrices` requires `currency_code`, uses `quantity` for tiers, and matches every other context key against free-text rule attributes (`price_rule.attribute`, `price_list_rule.attribute`). No attribute list is fixed, so `sales_channel_id` is a legal rule attribute. A price or list applies only if **all** its rules match. An attribute missing from the context means no match, without an error.

| Path | Region | Currency | Customer group | Sales channel | Source |
|---|---|---|---|---|---|
| `GET /store/products`, `/store/products/:id`, `/store/product-variants` (and `/:id`) | yes | yes, from the region | yes, if signed in | **no** | `medusa/dist/api/utils/middlewares/products/set-pricing-context.js` `setPricingContext` builds `{region_id, currency_code, customer.groups}` only |
| `POST /store/carts` with `items` | yes | only if sent in the body, otherwise from the region | yes | **no** | `core-flows/dist/cart/workflows/create-carts.js` `createCartWorkflow`: the `cart` object given to `getVariantsAndItemsWithPrices` has no `sales_channel_id` |
| Add item | yes | yes | yes | **yes** | `add-to-cart.js` `addToCartWorkflow` loads `cartFieldsForPricingContext` = `core-flows/dist/common/utils/fields.js` `fieldsForPricingContext`, which lists `sales_channel_id` |
| Change quantity | yes | yes | yes | **yes** | `update-line-item-in-cart.js` `updateLineItemInCartWorkflow`, same field list |
| Forced refresh (new region, locale or tax address) | yes | yes | yes | **yes** | `refresh-cart-items.js` `refreshCartItemsWorkflow`, fields `cartFieldsForRefreshSteps` |
| Flat shipping price | yes | yes | no | **yes** | `list-shipping-options-for-cart-with-pricing.js`: `calculated_price: { context: cart }` |
| Our checkout start check | yes | fixed `eur` | no | **no** | `src/api/store/ac/checkout/[cart_id]/start/route.ts` `validateCart`, `QueryContext({region_id, currency_code})` |

The cart workflows also pass address fields, totals, locale, email and customer ID (`fieldsForPricingContext`).

Facts that matter for the design:
- **The product routes use the sales channel only as a filter.** `filterByValidSalesChannels` takes it from the publishable key and never hands it to `setPricingContext`. On the list route, `applySalesChannelCrossModuleFilter` (`medusa/dist/api/store/products/middlewares.js`) even removes the filter while the database has only one sales channel.
- **The gap can be closed in our code.** `medusa/dist/loaders/api.js` loads core routes before project routes, and `framework/dist/http/routes-sorter.js` keeps insertion order for equal paths. A project middleware on the same path should therefore run after `setPricingContext` and before the route handler, and can add `sales_channel_id` to `req.pricingContext`. Running order: not verified.
- `createCartWorkflow` has a `setPricingContext` hook, and its result is merged into the price context. A hook takes one handler (`workflows-sdk` `createHook`); we have none on it today. Our storefront creates carts without items, but the public API accepts them.
- **Price choice** (`pricing/dist/services/pricing-module.js` `calculatePrices`): a matching price-list price comes before a base price, then more rules, then the lowest amount. List type `override` always wins over the base price. Type `sale` takes the lower of the two and keeps the base price as the original price.
- **VAT basis** (`isTaxInclusive`, same file): the region's preference counts only if the price itself has a `region_id` rule; otherwise the currency preference counts. Our seed sets EUR to tax-inclusive (`src/scripts/seed-demo.ts`), so both give VAT-inclusive prices. Without that EUR setting, VAT would be added on top.
- **Stale rule names between processes.** With more than 10 context values, `PricingRepository` drops keys missing from an in-memory list of known rule attributes. Only a price write in the same process clears that list. Product pages stay under 10 values; a cart with an address and email goes over. If the worker writes the first `sales_channel_id` rule while the API server is running, the cart can fall back to the base price.
- A cart line keeps its price until it is changed or force-refreshed. Changing only the cart's `sales_channel_id` does not reprice it (`update-cart.js`: `force_refresh` covers region, locale and tax address). `POST /store/carts/:id` accepts `sales_channel_id` (`medusa/dist/api/store/carts/validators.js` `UpdateCart`), and that route has no check against the publishable key (`carts/middlewares.js`).

## 2. Options

| Option | Works in 2.23.0 | Cart price = product page price | Payment checks | `price_hash` | Work |
|---|---|---|---|---|---|
| **A. One `override` price list per store**, rule `sales_channel_id` | Yes. The admin API accepts any rule name (`medusa/dist/api/admin/price-lists/validators.js`) | Only with our middleware and hook | Start route must add the channel and compare amounts (2.1) | Must be per store (2.2) | Small to medium |
| **B. Price rule `sales_channel_id` on the variant's own prices** | Yes, same matching | Same gap and fix as A | Same as A | Same as A | Small to medium, but fragile |
| **C. One region per store** | **Not for two stores in one country.** `region/dist/services/region-module.js` `validateCountries` refuses a country that already has a region; `region_country` has one row per country | Yes, without extra code | Start route requires exactly one country per region, so a region without a country fails | Region already stands for market | Small, but does not meet the need |
| **D. One product or variant per store** | Product: yes, as duplicates. Variant: no, the channel link is per product (`link-modules/dist/definitions/product-sales-channel.js`), so each store would list all variants | Yes | None | One per product | Large |
| **E. Separate Medusa installations** | Yes | Yes | Separate webhooks, keys, orders | Separate | Largest |

- **B is fragile.** Any price update through `updatePriceSets_` (`pricing/dist/services/pricing-module.js`) deletes the variant prices missing from the request. It skips price-list prices (`price_list_id: null` filter). One ordinary price edit could therefore delete a store price in B, but not in A. Our import also stops with `protected_prices` when a variant has extra prices (`src/modules/catalogue-import/lib/plan.ts`).
- **D breaks our identity rules.** SKU and product handle are unique (`product/dist/models/product-variant.js`, `product.js`), and one supplier product is one link with one `product_id`. Content, validation and stock mapping would be duplicated per store.
- **E contradicts** the shared backend in [ADR-0001](../../../architecture/adr/ADR-0001-technology-stack.md) and the single backend and database in [ADR-0002](../../../architecture/adr/ADR-0002-architecture-style.md).

### 2.1 Effect on our payment checks (A and B)
- **Unchanged:** the cart binding hash already covers region, sales channel, unit prices and totals (`src/lib/checkout/cart-binding.ts` `bindingPayload`). Stripe amounts come from the cart total, and the webhook compares amounts (`src/modules/stripe-checkout/webhook.ts` `amountMatches`).
- **Gap today:** `validateCart` checks that a price exists, not that the line price equals the current price. A shopper could add an item in a cheap store, move the cart to another store and pay the cheap price there. An outdated price also passes.
- **Needed:** pass `sales_channel_id` and compare each `unit_price` with the calculated amount; refuse on a difference. Reject `sales_channel_id` in `POST /store/carts/:id`.
- **Separate gap:** `STOREFRONT_URL` is one value for all stores (`src/modules/stripe-checkout/client.ts`), so every customer returns to the same storefront. `store_profile` needs a return URL, chosen on the server from the cart's sales channel.

### 2.2 Effect on PROMPT-006
- Section 7.1 hashes price per variant and market, with no store. The price loader is not in this commit. It must use the calculated price **with** the store's sales channel: reading `price_set.prices` omits price-list prices (`normalizePriceSetConfig`, `pricing-module.js`).
- `price_hash` should cover store, market, variant, amount, currency and VAT basis. A store B price change then does not expire store A's run.
- `validation_run.store_id` exists, but `latestFinishedRun` (`src/modules/product-validation/service.ts`) selects by link only, so a run for store B would replace store A's. Eligibility must be per link and store.
- The minimum margin must be checked against each store's own price.

## 3. Recommendation

**Option A: one Medusa store, one sales channel per storefront, one `override` price list per store with the single rule `sales_channel_id = [that channel]`.**

Reasons:
1. The cart already supports it. Our code only closes the product-page and cart-creation gaps.
2. Store prices survive ordinary price edits, unlike option B.
3. Product, stock, supplier link and validation stay single records, as ADR-0002 requires.

Rules to add to section 7.2:
- Each publishable key has exactly one sales channel. With several, the price query would match every listed store.
- The price list is created active and with its rule when the store is created, and the API server is restarted before the first store price is used. A list **without** rules applies to all stores.
- If NL and DE prices differ, the price row gets a `region_id` rule. No quantity tiers: product pages do not send a quantity.
- A missing store price silently falls back to the base price. Publication therefore requires a store price for every variant and market.
- The store's channel is linked to the stock location. Otherwise `prepareConfirmInventoryInput` (core-flows) refuses items with managed stock.

Code needed, about one backend wave (GUESS): product middleware, cart-creation hook, start-route comparison, cart-update guard, per-store return URL, `store_profile` and price-list setup.

### 3.1 Test to write before section 7.2 is frozen
`apps/backend/integration-tests/http/multi-store-pricing.spec.ts`, on real Medusa and Postgres with the fixture Stripe server. Setup: two sales channels, two keys, one product, NL and DE regions, base price 20.00, store A 25.00, store B 30.00.

| # | Proves |
|---|---|
| 1 | List, detail and variant routes show 25.00 with key A and 30.00 with key B, VAT-inclusive |
| 2 | Adding an item, changing its quantity, and creating a cart with items all give the same price as the page |
| 3 | The price stays the same after email, full address and shipping are set (more than 10 context values), and after a region change |
| 4 | Case 3 also holds when a **second process** wrote the first store price, with the restart rule above |
| 5 | Checkout start sends 25.00 or 30.00 plus shipping to Stripe, and the order has the same total |
| 6 | Moving a cart from A to B is refused; an outdated line price is refused at start |
| 7 | An ordinary base-price edit leaves both store prices unchanged |
| 8 | With no store price the page shows 20.00 (the fallback), and publication refuses |
| 9 | Removing the product from A hides it in A only; B still sells it |

Cases 1 to 4 and 7 decide the pricing design. If 1 or 2 fails with the middleware, use our own `/store/ac/products` route that passes the sales channel, and repeat the test.

## 4. Publishing and unpublishing per store

### 4.1 Records that change
| Step | Record | Scope |
|---|---|---|
| Set store price | `price` rows in the store's price list (`batchPriceListPricesWorkflow`) | Store |
| Make visible | `product_sales_channel` link (`linkProductsToSalesChannelWorkflow`) | Store |
| Make sellable, last | `product.status` = `published` (`updateProductsWorkflow`) | **All stores** |
| History | `publication_event`, `lifecycle_event`, `approval.consumed_at` | Ours |

- `product.status` is one field for all stores. Unpublishing from one store removes only its link. The status returns to `draft` only when no store still publishes the product.
- Do not send `sales_channels` to `updateProductsWorkflow`: it replaces all links, including other stores' (`prepareToDeleteSalesChannelLinks`).
- **Our import links every new draft to its configured sales channel** (`src/modules/catalogue-import/lib/apply.ts`). Publishing for store B would also make the product visible there. Publication must first remove, or refuse, any link without its own approved publication.
- **The cart does not check the channel link.** `getVariantsAndItemsWithPrices` checks only that the product is published. After unpublishing, an item can still be added through the API; our start route refuses it (`inChannel`).
- A Stripe page opened before unpublishing stays payable for up to 31 minutes (`CHECKOUT_SESSION_MINUTES`). Our completion hook checks the cart binding, not the publication, and `core-flows` `complete-cart.js` has no product-status or channel-link check, so the order should go through (not verified at runtime).

### 4.2 What a rollback must restore
`publication_event` stores the state before and after: product status, whether this store's link existed, and this store's price rows (amount, currency, rules, or "none"). Rollback is a new recorded event that restores **this store's** link and prices. It recalculates the product status from the stores that are live now, because another store may have published since. It never restores other stores' links, stock or the base price.

### 4.3 Consuming the approval
**The approval and the Medusa changes cannot safely share one transaction.**
- `consumeApproval` (`src/modules/lifecycle/service.ts`) uses the approval and runs our write in one transaction on the lifecycle module's own database manager.
- Medusa's workflow steps call the product, pricing and link modules without that transaction (for example `associateProductsWithSalesChannelsStep`, `updateProductsStep`). Each module commits separately, and workflows undo failures with compensating steps, not a database rollback.
- Passing our transaction to another module is unsafe: each module builds its own database manager with only its own tables (`utils/dist/modules-sdk/loaders/mikro-orm-connection-loader.js`). The exact failure is not verified.
- Direct SQL on Medusa's tables inside the callback would be atomic, since the connection is shared. It would bypass module ownership (ADR-0002), Medusa's events and its checks. Not recommended.

Recommended sequence:
1. **One transaction:** recalculate the evidence hash, consume the approval, and insert `publication_event` as `pending` with the before and intended states.
2. Run the Medusa steps in the order of 4.1. Every step can be repeated safely.
3. Read the result back, mark the event `applied`, and record the lifecycle transition.
4. On failure, undo the steps and mark the event `failed`. After a crash, a job finishes or undoes `pending` events, under a lock per product. It re-checks validation and the store switch before finishing. One approval belongs to one event, so a retry needs no second approval.

Nothing becomes visible without a consumed approval. The worst case is an approved product that is not visible yet, or a partly applied publication until the job repairs it.

### 4.4 Contract points for the CEO
- Section 5.1 requires the hash check and the guarded write in one transaction. Section 7.2 should define the guarded write as the `pending` publication event.
- **Lifecycle state is per link, not per store.** `checkTransition` (`src/modules/lifecycle/rules.ts`) refuses 7 → 7, so a second store cannot record its publication. Recommended: state 7 means "published in at least one store", and `publication_event` holds the state per store.

## 5. Decisions only the owner can make

| # | Question | Recommendation |
|---|---|---|
| 1 | May the same product have a different price in different stores, also within one country? | Yes. Each store price must meet the 20 % minimum margin by itself |
| 2 | If a store has no price of its own for a product, may it use the general price? | No. Block publication until a price for that store is approved |
| 3 | Does each store need its own approval for a product? | Yes: one approval per product and store, covering the price shown in it |
| 4 | May an admin take a product offline immediately, without prior approval? | Yes. It is recorded, and going online again needs a new approval |
| 5 | When a product goes offline, may a customer who is already on the payment page finish? | Yes, for at most 31 minutes. Cancelling open payments is extra work and can be added before real sales |
| 6 | May a store price be shown as a discount from the general price? | No. Show it as the normal price; discounts need their own rules first |
| 7 | Do all stores share one seller and one Stripe account? | Yes while testing. Ask a tax or legal adviser before real sales |

## 6. Not verified
Nothing was executed: no test, server or database. Open until the test in 3.1 runs: middleware order, the price-list rule in practice, VAT basis of price-list prices, and the two-process effect. Whether the Medusa admin screens show or keep a `sales_channel_id` rule correctly was not fully checked, so prices should be set through our own service. Caching is off in our configuration (`medusa/dist/feature-flags/caching.js`, default off); if it is enabled later, repeat the test.

## Change log
- 2026-12-11 v0.1 (PROMPT-007 spike): created from source reading of Medusa 2.23.0.
