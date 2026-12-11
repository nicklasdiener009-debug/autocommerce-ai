# PROMPT-007 several stores and launch: implementation plan

Status: DRAFT, owner questions answered (owner, 2026-12-11: all seven recommendations accepted); waiting for plan approval. Implementation starts only after PROMPT-006 (PR 85) is merged.
Owner: CEO (lead session)

This plan covers lifecycle states 6 and 7 for several stores: store setup, a price per store, the launch package, approval, publication, unpublishing and rollback. The design comes from the [pricing spike](multi-store-pricing-spike.md), which this plan does not repeat. The contract is [product-lifecycle.md](../../../architecture/product-lifecycle.md): section 7.2 is still a draft, and wave 0 replaces it with section 4 of this plan. Where the two differ after the freeze, the contract wins.

**Source limit.** The original PROMPT-007 text is not in the repository. This plan uses the contract (sections 2, 4, 5.1, 7.1, 7.2, 9), the spike, the [handoff](../PROMPT-006/HANDOFF.md) and the owner's answers below. If the owner still has the original text, compare it in wave 0.

## 1. Outcome
An admin can create a store (a sales channel with its own publishable key, price list and profile), set a price for each product in that store, build a launch package, and ask for approval. After a signed-in admin approves it and the store's publication switch is on, the product is published in that store only. An admin can take it offline in one store at any time and roll a publication back. Every step is recorded. Nothing is published, priced or taken offline by a job or an AI.

Not in scope: real deployment (no server, D-024), live Stripe, campaigns and measurement (PROMPT-008), discounts and promotions, and a separate seller or Stripe account per store.

## 2. Owner decisions (all recommendations accepted, 2026-12-11)
D-number assigned when this plan is merged, because other threads add decisions at the same time.

| ID | Question | Decision | Consequence for the build |
|---|---|---|---|
| P7-01 | Different prices per store, also within one country? | Yes. Each store price must meet the 20 % minimum margin on its own | Validation checks the margin per store (wave 2) |
| P7-02 | Fall back to the general price when a store has none? | No | Publication refuses a variant and market without a store price. Medusa's silent fallback stays possible only for products that are not published there |
| P7-03 | Approval per store? | Yes, one per product and store, covering the price shown there | `approval.store_id` is required for `launch` and `publication`; the evidence hash includes that store's prices |
| P7-04 | Take offline without approval? | Yes, recorded; going online again needs a new approval | Unpublish route needs a signed-in admin (`actor_type` `user`), no approval record |
| P7-05 | Finish a payment already open when a product goes offline? | Yes, for at most 31 minutes | No cancellation of open Checkout Sessions in this prompt; documented as a limit |
| P7-06 | Show a store price as a discount? | No | Store price lists are type `override`, never `sale`, so no original price is returned |
| P7-07 | One seller and one Stripe account for all stores? | Yes while testing; a tax or legal adviser before real sales | One Stripe configuration; only the return URL differs per store |

## 3. Evidence already available
- **PR 84 (experiment, not for merge)** ran the spike's test on real Medusa and Postgres in CI: `backend-integration` job of run 48771537616 on `9bee54d`, `PASS integration-tests/http/multi-store-pricing.spec.ts`, 126 of 126 tests in 13 suites. The nine cases cover spike cases 1, 2, 3, 7, 9, the first halves of 6 (a cart cannot move to another store) and 8 (no store price shows the base price), a key with two stores, and a shop without store price lists behaving as before. This settles the middleware order and the price-list rule in practice.
- **Still open from the spike:** case 4 (a second process writes the first store price), case 5 (the amount sent to Stripe and the order total per store), the second half of case 8 (publication refuses) and the VAT basis of price-list prices, which case 1 checks only through the displayed amount.
- **PR 83 (checkout price guard, reviewed, not merged)** already makes checkout start compare every line price with the price Medusa calculates now, with `sales_channel_id` in the context (`src/lib/checkout/current-price.ts`). That closes the spike's "outdated price" gap and the "cheap store" gap at payment time. PROMPT-007 builds on it and does not write a second comparison.

## 4. Section 7.2 to freeze in wave 0
- **Stores.** One Medusa store, one sales channel per storefront. `store_profile {id, sales_channel_id (unique), publishable_key_id, price_list_id, market: nl|de, currency: eur, locales, storefront_url, publication_enabled (default false), restart_required (default true), created_at}`. Each publishable key has exactly one sales channel; a store with a second channel on its key is refused at setup and at every publication.
- **Store prices.** One active price list per store, type `override`, with exactly one list rule `sales_channel_id = [the store's channel]`. A price row may add a `region_id` rule when NL and DE prices differ; no quantity tiers and no other rules. The list is created active with its rule when the store is created, never without the rule. Prices are written only through the store-launch service (`batchPriceListPricesWorkflow`), not the Medusa admin screens. After a store's first price is written, the API server and worker restart before that store publishes (`store_profile.restart_required` stays true until both have restarted).
- **Price change on a published product** needs a new approval (`price` subject, store-bound, one-shot) before it is written; the old price stays until then.
- **Validation per store** (extends 7.1, which today blocks any price list). A run has a `store_id`. Its price inputs are the prices Medusa calculates with that store's sales channel and each market's region. The store's own list, shaped as above, no longer blocks; any other live list, tier or rule still does. `price_hash` covers store, market, variant, amount, currency and VAT basis, so a change in store B does not expire store A. Eligibility is per link **and** store: the latest finished run for that pair. The margin rule applies to each store price.
- **Launch package** (state 6), per link and store, append-only: `{id, link_id, product_id, store_id, validation_run_id, prices (per variant and market, with margin), catalogue_hash, readiness, evidence_hash, created_by, created_at}`. `readiness` re-checks what 7.1 leaves to PROMPT-007: stock and cost fresh, a shipping option per market, no open duplicate match, the store switch, a store price for every variant and market. A package with a failed readiness check cannot be submitted.
- **Approval.** `launch` approval per package (state 5 → 6), `publication` approval per product and store, both bound to `store_id` and the package's `evidence_hash`, one-shot, 30 days at most (5.1).
- **Publication** follows spike section 4.3: one transaction re-checks the approval and hash, consumes it and writes `publication_event` as `pending` with the before and intended states; then the Medusa steps in order (store prices, sales channel link, product status last); then the read-back marks it `applied`. Failures undo the steps and mark it `failed`; a job finishes or undoes `pending` events under a lock per product, re-checking validation and the switch. Links to stores without their own applied publication are removed first (the import links every draft to its configured channel). `updateProductsWorkflow` is never called with `sales_channels`.
- **Unpublish** (P7-04) removes only that store's link, records the event, and sets `product.status` to `draft` only when no store still publishes the product. **Rollback** is a new event that restores that store's link and prices from the stored before state and recalculates the product status; it never touches other stores, stock or the base price.
- **Lifecycle state** stays per link: state 7 means "published in at least one store". The first store's publication moves 6 → 7, the last store's unpublish moves 7 → 6, and `publication_event` holds the state per store. `checkTransition` stays unchanged.
- **Checkout.** Cart update refuses any `sales_channel_id` in the body (400 `sales_channel_not_allowed`). The Stripe return URL comes from the cart's store profile on the server, never from the request.
- **Monitoring** (`src/lib/monitoring/`) reports, for each published product and store: expired validation, missing store price, stale stock or cost, and unpublish candidates. It never unpublishes; an admin decides.

## 5. Design notes
- **Module `store_launch`** (`src/modules/store-launch/`): `store_profile`, `launch_package`, `publication_event`. Pure rules in `src/lib/launch/` (readiness, evidence hash, before and after states, rollback plan); no database or network.
- **Store pricing glue** in `src/lib/store-pricing/`: the product-route middleware that adds `sales_channel_id` to `req.pricingContext`, the `createCartWorkflow.hooks.setPricingContext` handler and the cart-update guard. PR 84 has a working version; wave 1 rewrites it on `main` with the review notes, it is not merged from the experiment branch.
- **Admin routes only**, under `/admin/ac/stores` and `/admin/ac/launch`: create and read stores, set the publication switch, set store prices, build and read packages, request approval, publish, unpublish, roll back, read events. The switch, publish, unpublish and rollback need `actor_type` `user`; API keys get 403.
- **Storefront.** One Next.js app, deployed once per store with that store's publishable key (`NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY`). Pricing needs no storefront change. The E2E test runs the app twice with two keys.
- **No new technology.**

## 6. Waves
At most three workers at once; each file has one owner. The lead owns `product-lifecycle.md`, the decision register, `medusa-config.ts`, `middlewares.ts`, `.env.example`, `package.json` and `.github/`. On the owner's Mac, workers run in Orca worktrees and servers in Herdr (CLAUDE.md routing).

| Wave | Task | Owner | Files | Depends on |
|---|---|---|---|---|
| 0 | Freeze section 7.2, record P7-01..07, shared types and fixtures | Lead | contract, decision register, `src/lib/launch/types.ts`, `__fixtures__/` | PR 85 merged |
| 1 | A: store-pricing middleware, cart hook, cart-update guard | backend-worker | `src/lib/store-pricing/**`, `src/workflows/hooks/**` | PR 83 merged |
| 1 | B: `store_launch` module, migration, store setup and price service | backend-worker | `src/modules/store-launch/**` | |
| 1 | C: pure launch rules: readiness, evidence hash, rollback plan, property tests | backend-worker | `src/lib/launch/**` (except `types.ts`) | |
| 2 | D: validation per store (price loader with channel, per-store hash and eligibility, margin per store) | backend-worker | `src/lib/validation/**`, `src/modules/product-validation/**` | A |
| 2 | E: Stripe return URL from the store profile | backend-worker | `src/modules/stripe-checkout/**` | B |
| 2 | F: import links drafts to no store until published | backend-worker | `src/modules/catalogue-import/**` | B |
| 3 | G: launch package, approval, publication, unpublish, rollback, recovery job, routes | backend-worker | `src/lib/launch/publish/**`, `src/api/admin/ac/stores/**`, `src/api/admin/ac/launch/**`, `src/jobs/publication-recovery.ts` | B, C, D |
| 3 | H: monitoring report and route | backend-worker | `src/lib/monitoring/**`, `src/api/admin/ac/monitoring/**` | B, D |
| 4 | I: spike cases 1-9 on `main` including 4, 5 and 8, publication tests, two-store E2E; existing payment, order, guest, email and validation tests stay green | test-reviewer reports, lead writes | `integration-tests/http/store-*.spec.ts`, E2E | G |
| 5 | Independent security and code review, stage report | reviewers who wrote none of it | `docs/org/reports/PROMPT-007/**` | I |

One PR per wave. HTTP integration tests share a fixed port, so only one worktree runs them at a time.

## 7. Tests that must exist
- Spike section 3.1, all nine cases, with case 4 using two processes and the restart rule, and case 5 checking the Stripe amount and order total per store.
- A store price list without its rule, or a key with two channels, is refused at setup and at publication.
- Publication: refused without a store price for every variant and market (P7-02), without an approval for that store (P7-03), with an expired or used approval, with a changed evidence hash, with the switch off; an API key gets 403.
- Publishing in store B never makes the product visible in store A, including after an import run.
- A crash after each Medusa step leaves a `pending` event that the job finishes or undoes, and no step runs twice in a visible way.
- Unpublish in one store leaves the other store selling; the last unpublish sets `draft` and moves 7 → 6. Rollback restores only that store.
- Validation: a store B price change expires only store B's eligibility; margin below 20 % in one store fails only that store.
- Property tests for readiness and the evidence hash: input order does not change the result; any missing input never gives ready.
- No test, job or route changes a price or publication status without the recorded approval or admin action.

## 8. Risks and limits
- **Silent fallback.** Medusa shows the base price when a store price is missing. Publication prevents it for published products; monitoring reports it if a price is deleted later.
- **Rule names cached per process** (spike section 1). The restart rule handles a new store; forgetting it can charge the base price in a full cart. Wave 4 case 4 proves the rule.
- **Open payments** stay payable for up to 31 minutes after unpublishing (P7-05).
- **Automatic promotions** can lower any price and are not checked by validation (known gap from PROMPT-006). Do not create promotions until a rule exists.
- **CI step.** The module integration test step is still missing from `e2e.yml` and needs the owner's workflow permission (handoff). Wave 2 changes validation, so it should be in place before wave 2.
- **Rollback of a wave:** revert its merge commit. The `store_launch` down migration drops publication history, so export it first.

## Change log
- 2026-12-11 CEO (lead session, thread 3): first draft from the spike, PR 84's CI result, PR 83 and the owner's answers to P7-01..07.
- 2026-12-11 CEO (lead session, thread 3): cart guard answers 400 like PR 84; wave 1 briefs AG-007-01..03 added.
