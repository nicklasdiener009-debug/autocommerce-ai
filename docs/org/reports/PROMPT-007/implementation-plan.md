# PROMPT-007 several stores and launch: implementation plan

Status: approved (owner, 2026-12-11: "do what you think is best", answers P7-01..07 as D-032); wave 0 done, wave 1 ready to dispatch.
Owner: CEO (lead session)

This plan covers lifecycle states 6 and 7 for several stores: store setup, a price per store, the launch package, approval, publication, unpublishing and rollback. The design comes from the [pricing spike](multi-store-pricing-spike.md), which this plan does not repeat. The contract is [product-lifecycle.md](../../../architecture/product-lifecycle.md): section 7.2 is still a draft, and wave 0 froze it (v1.5). Where the two differ, the contract wins.

**Source limit.** The original PROMPT-007 text is not in the repository. This plan uses the contract (sections 2, 4, 5.1, 7.1, 7.2, 9), the spike, the [handoff](../PROMPT-006/HANDOFF.md) and the owner's answers below. If the owner still has the original text, compare it in wave 0.

## 1. Outcome
An admin can create a store (a sales channel with its own publishable key, price list and profile), set a price for each product in that store, build a launch package, and ask for approval. After a signed-in admin approves it and the store's publication switch is on, the product is published in that store only. An admin can take it offline in one store at any time and roll a publication back. Every step is recorded. Nothing is published, priced or taken offline by a job or an AI.

Not in scope: real deployment (no server, D-024), live Stripe, campaigns and measurement (PROMPT-008), discounts and promotions, and a separate seller or Stripe account per store.

## 2. Owner decisions (all recommendations accepted, 2026-12-11)
Recorded as D-032.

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

## 4. Contract
Frozen in wave 0 as [product-lifecycle.md](../../../architecture/product-lifecycle.md) section 7.2 (v1.5, D-032): stores, store prices, validation per store, launch package, approvals, publication with recovery, unpublish, rollback, lifecycle state, monitoring and routes. That section is the only source; this plan does not repeat it.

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
- 2026-12-11 CEO (lead session, thread 3): wave 0 after PR 85 merged: contract section 7.2 frozen (v1.5), D-032 recorded, section 4 replaced by a link, shared launch types and fixtures added.
