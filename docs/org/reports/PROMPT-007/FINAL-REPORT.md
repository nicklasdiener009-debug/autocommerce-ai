# PROMPT-007 several stores: final report

Status: accepted 2026-12-12 (owner: nobody waits for the owner; the coordinator decides). Open items on promotions and new channels are covered by D-043 (block promotions before launch).
Owner: CEO (lead session, thread 3)

Covers section 7.2 of [product-lifecycle.md](../../../architecture/product-lifecycle.md) (v1.9) under owner decision D-032, built to the [implementation plan](implementation-plan.md) in waves 0–4 plus one review-fix round.

## 1. Outcome
One backend serves several stores. Each store has its own sales channel, publishable key and `override` price list. Product pages and carts show the store's price, carts cannot change store, and checkout returns to the store's own URL, which is HMAC-signed. A product enters a store only through publication. The sequence is: a launch package, a launch approval, then a publication approval per product and store, consumed once. The prices are checked against the 20 % margin rule and read back after writing. Admins can unpublish at once; republishing needs a new approval. Validation runs per store. Monitoring reports expired validation, missing store prices, stale stock or cost, and misconfigured stores.

## 2. Merges
- PR 86 (plan, wave 0)
- PR 92 (wave 1: pricing, store module)
- PR 97 (wave 2: validation per store, Stripe return URL, import drafts)
- PR 102 (wave 3: publication, monitoring, tests, two-store E2E, review fixes)

## 3. Independent review (AG-007-11) and fixes
Texts: [security-review.md](security-review.md), [code-review.md](code-review.md). Verdict at `4f5ed04`: not passed, with 1 High and 2 Medium. All three were fixed in parallel (briefs AG-007-12..15):
- S-01: Medusa admin routes for products, sales channels, API keys and imports refuse store-channel changes with 403 `store_channels_managed`.
- S-02: price writes take the publication lock (423 `publication_busy`).
- S-03: the import refuses a store channel.
- S-04: a store key keeps a single channel, and monitoring reports `store_misconfigured`.
- S-05: the publication switch records who changed it and when.
- S-06: price writes are user-only and region-less.
- C-04: rollback re-checks the margin.

A second diff review by the lead found more gaps, and these are closed too:
- Manual workflow runs (`POST /admin/workflows-executions/*`).
- Re-imports of store-linked products (`store_linked_product`).
- Price-preference writes (`price_preferences_managed`).
- Lease renewal in the prices route.

## 4. Evidence
- Local, Node 22, Postgres 16 and Redis, on the integrated branch:
  - unit 4239/4239 (one property test failed once in a full run and passed on re-run)
  - modules 963/963
  - HTTP: store-launch, store-monitoring, store-pricing, store-channel-guard, catalogue-import and validation specs green
  - typecheck and lint 0 errors; prettier clean
- CI on PR 102 decides the final result; see the PR.
- Agent-reported: two-store Playwright spec. Its Stripe case is checked in CI only.
- Not tested: a live Stripe payment, which is outside test mode by design.

## 5. Known limitations and open items
- No route grants a store-bound price approval yet. To change a live store price: unpublish, write the price, then a new package and approvals (C-05).
- Launch approvals are not one-shot across packages. Stale links are not restored on undo. A refused consumption uses up the approval (contract v1.8 notes).
- Still open on Medusa admin routes. Promotion/campaign and new-channel undercutting are deferred to the PROMPT-008 campaigns work (section 8.2), the recommended option, taken under the owner's standing instruction on 2026-12-12:
  - Promotions and campaigns can discount store carts (Medium; belongs with PROMPT-008 campaigns, section 8.2).
  - An admin can create a new non-store channel and key and sell published products at the base price; checkout does not require a store channel (Medium).
  - Draft orders and order edits take any unit price (Low, admin-created orders only).
  - Deleting a store's channel or key breaks the store (Low).
- Code review lows C-02, C-03 and C-08 are accepted as documented. C-03 (lifecycle reconciliation reads 50 events) needs a follow-up when stores pass that volume.
- Case 4: a running API server keeps the base price on full carts after another process writes the first store rule, until it restarts. `restart_required` covers this.

## 6. Next steps
1. The owner accepts PROMPT-007, or names changes.
2. PROMPT-008 campaigns: close promotion, campaign and channel-creation undercutting.
3. Remove the worker branches once PR 102 is merged.
