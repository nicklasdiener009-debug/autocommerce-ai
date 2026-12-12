# PROMPT-007 security review (AG-007-11)

Reviewer: independent Claude session (wrote no PROMPT-007 code), 2026-12-11. Read-only.
Scope: `claude/prompt-007-wave-3` at `4f5ed04`, PROMPT-007 paths from the brief (all under `apps/backend/`). The brief's base `22d2bca` also contains PROMPT-004..006 code, so the PROMPT-007 changes were read as `git diff d3b9de3..4f5ed04` (PR 85 merge, before the first PROMPT-007 commit; 114 commits). Checked against product-lifecycle.md sections 4, 5.1, 7.1, 7.2 and D-032.

## Verdict

**Not passed: 1 High open.** No Critical. The PROMPT-007 code paths themselves (publish, unpublish, rollback, recovery, approvals, store prices, checkout return URL) hold up well and are well tested. The High finding is that Medusa's own admin product and sales-channel routes, which PROMPT-007 left open, put a product into a store without any approval, at the general price. I reproduced it.

## Gates run by the reviewer (Node 26.15.0, Postgres 16, Redis 7, at 4f5ed04)

| Gate | Command (in `apps/backend`) | Result |
|---|---|---|
| Typecheck | `pnpm run typecheck` | exit 0 |
| Lint | `pnpm run lint` | exit 0 |
| Unit | `pnpm run test:unit` | 98 suites, 3,381 tests passed |
| Modules | `pnpm run test:integration:modules` | 30 suites, 777 tests passed |
| HTTP | `pnpm run test:integration:http` | 20 suites, 189 tests passed |

`grep` for `.skip`, `.only`, `.todo`, `xit`, `xdescribe` in every changed spec found none.

## Findings

### S-01 High: Medusa admin routes publish a product into a store with no approval, at the general price
- **Where:** `src/api/middlewares.ts:165-170` blocks only `POST`/`DELETE /admin/price-lists[/*]`. Open: `POST /admin/products/:id` (`sales_channels`, `status`), `POST /admin/sales-channels/:id/products`, `POST /admin/products/batch`, product import, and `POST /admin/api-keys/:id/sales-channels`.
- **Breaks:** brief questions 1, 2 and 3. Also D-032 item 2 (never the general price) and item 3 (one approval per product and store), and section 7.2 (publication needs `publication_enabled`).
- **Evidence (reproduced):** a local scratch spec (not committed) seeds the demo, creates a store with `storeSetup().createStore` (`publication_enabled=false`, no store prices), and a draft product with base price 1000 that is linked to no channel. Then, with a **secret API key** (actor_type `api-key`):
  - R1 `POST /admin/products/:id {sales_channels:[{id: store channel}], status:"published"}` returned 200. `GET /store/products` with the store's publishable key then returned the product at `calculated_amount` 1000, the general price. `/admin/ac/launch/events?product_id=` showed 0 events.
  - R2 `POST /admin/sales-channels/:store_channel/products {add:[product]}` plus `POST /admin/products/:id {status:"published"}` gave the same result: 200, visible at 1000.
- **Likely also payable.** Checkout start (`src/api/store/ac/checkout/[cart_id]/start/route.ts:243-262`) only requires the product to be `published`, linked to the cart's channel and priced. The general price passes all three. This part is not reproduced (it needs Stripe fixtures).
- **Impact:** anyone with an admin login or a secret API key (the "agent" key type the contract keeps away from person-only acts) bypasses the whole approval, evidence-hash and switch chain. Monitoring does not catch it, because it only looks at products with an applied publication event.
- **Fix:** add middlewares that refuse (403 `store_channels_managed`):
  - a product write whose body has `sales_channels`;
  - `POST /admin/sales-channels/:id/products` when `:id` is a store's channel;
  - `POST /admin/products/:id` with `status: "published"` when the product is linked to a store channel without an applied publication, or more simply any status change on a product with a `publication_event`;
  - `/admin/api-keys/:id/sales-channels` for a store's key;
  - and the batch and import routes.
  Add an HTTP test with a secret key and with a signed-in user for each. If the owner accepts admin-user access as residual risk, record it next to the section 5.1 residual and still block API keys.

### S-02 Medium: a store price write can race a publication and go live unapproved
- **Where:** `src/api/admin/ac/stores/[id]/prices/route.ts:41-66` checks "linked or live" outside any lock, then calls `StoreSetup.setStorePrices`. That call locks `store-launch:prices:<store>` (`src/modules/store-launch/setup.ts:249`). Publication locks `store-launch:publication:<product>` (`src/lib/launch/publish/publish.ts:63`). The two never exclude each other.
- **Sequence:**
  1. The price route reads `linked=false`.
  2. `publish` consumes the approval, links, and reads back the approved prices: `applied`.
  3. The price route writes a new amount.
  The product is now live with a price nobody approved, and no `price_approval_required` was raised. In the other order (the write lands between publish's `set_store_prices` and its read-back), read-back fails and the publish is undone, but the product was visible meanwhile.
- **Evidence:** code reading. No test covers concurrent price write and publication.
- **Fix:** take the product's publication lock (`withProductLock` for every product in the body) in the prices route, and re-check linked/live inside it. Alternatively, re-check linked/live inside `setStorePrices` under a lock shared with publication.

### S-03 Medium: catalogue import can link and publish into a store's channel
- **Where:** `src/modules/catalogue-import/lib/apply.ts:160-188`. `publishLast` links `ctx.targets.sales_channel_id`, resolved by name from `CATALOGUE_IMPORT_SALES_CHANNEL`, and sets `published`. Nothing checks that this channel is not a `store_profile` channel.
- **Impact:** if an operator points the import at a store's channel (for example to "import into store A"), products go live there without approval or store price. AG-007-06 removed the link on drafts but not this path.
- **Fix:** refuse at import plan or apply time when the target channel has a store profile (`findStoreByChannel`), with a test.

### S-04 Low: a store's publishable key can get a second channel; the store then shows the general price and nothing reports it
- **Evidence (reproduced, R3):** a secret API key's `POST /admin/api-keys/:store_key/sales-channels {add:[demo channel]}` returned 200, and setup-check then reports `publishable_key_other_channel`. With two channels, `addStoreToPricingContext` (`src/lib/store-pricing/index.ts:63-84`) adds no channel, so product pages show the general price. Medusa itself refuses cart creation for a multi-channel key (`store-pricing.spec.ts` "a key with two stores"), so no payment at that price, but the store stops selling.
- **Fix:** cover the key route in S-01, and add the setup check to monitoring for stores with live products.

### S-05 Low: the switch to turn publication on leaves no record of who did it
- **Where:** `src/modules/store-launch/service.ts:274-293` and `updateFlag` at `:600-616` update `publication_enabled` with no actor, time or event row. Section 7.2 calls turning it on "an owner decision per store".
- **Fix:** store `publication_enabled_by` and `publication_enabled_at`, or an append-only switch event, with the signed-in user's id.

### S-06 Low: the store prices route is open to secret API keys and writes region rows
- **Evidence (reproduced, R4):** a secret API key's `POST /admin/ac/stores/:id/prices` with a region-less row and a row with `region_id` returned 200 (`created: 2`). The contract (7.2, Approvals) says "The service writes only region-less list rows today". `prices/route.ts:19` accepts `region_id`, and publication writes region-less rows only (`src/lib/launch/publish/medusa.ts:44-54`). A regional row then shadows what publication writes. Read-back still matches, because `ownPrices` prefers the regional amount.
- **Impact:** not a bypass, because evidence hashes cover the effective price. But an agent key can change a store's unpublished prices, and that silently invalidates pending approvals.
- **Fix:** decide whether price writes are a person's act (`requireUser`). Either drop `region_id` from the schema, or update the contract.

## Questions from the brief

1. **Publish, store price or switch without a signed-in admin and a valid store-bound approval?** Through PROMPT-007 routes, no. Publish, unpublish, rollback and switch call `requireUser` (`launch/shared.ts:58-78`). The API-key 403 is tested (`store-launch.spec.ts:463`). `publish` re-collects the evidence, checks the launch approval, checks the publication approval's subject, store, hash, expiry and consumption (`package.ts:265-310`), and consumes it once under an advisory lock with `FOR SHARE` (`lifecycle/service.ts:554-602`). Tested at `store-launch.spec.ts:716` and `:777`. **But yes through Medusa's own routes (S-01).** Store prices can be written by API keys for products not linked to the store (S-06), by design.
2. **Pay a price other than the store's current price, or return to another store's URL?**
   - Carts: channel changes are refused (`store-pricing/index.ts:91-135`), carts created with items get the channel in their pricing context (the hook), and checkout start re-prices every line in the cart's channel (`current-price.ts:85`). Tested in `store-pricing.spec.ts` and `store-checkout-amount.spec.ts`.
   - Return URL: resolved on the server from the cart's channel and HMAC-bound to the cart (`stripe-checkout/return-url.ts:123-158`). The provider refuses an unsigned or foreign URL. Tested at `checkout-store-return.spec.ts:186` and `:205`.
   - Exceptions: the general price via S-01, and the S-02 race.
3. **A product in a store it was not approved for?** Import no longer links drafts (`catalogue-import.spec.ts:508`). Publication removes stale links (`publish.ts:197-211`). Rollback never relinks (`publish.ts:519-523`; recovery `recovery.ts:191-197`). Exceptions: S-01 and S-03.
4. **Crash and concurrency.** One event per approval (partial unique index `IDX_publication_event_approval_id_unique`). Product lock with renewal before every Medusa write (`publish.ts:76-128`). `finishPublicationEvent` only moves `pending` (`service.ts:491-503`). Recovery handles unconsumed, consumed and forward-only kinds, and is tested after every step (`store-launch.spec.ts:925`). The only gap found is S-02 (price writes outside the product lock).
5. **Personal data or secrets.** Launch, monitoring and checkout logs carry ids and codes only (`publish.ts:320-329`, `return-url.ts:53-58`). Events store link, prices and status. The HMAC key is the Stripe test key and is never logged. Nothing found.
6. **Tests.** No skipped or `.only` tests. The tests assert behaviour, not mocks. See code-review.md for gaps.
