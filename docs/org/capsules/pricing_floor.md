---
name: pricing_floor
description: Price recommendation, margin floor, proposals/apply, promotion floor guard.
---
# Capsule: pricing_floor
Last verified: task/FINAL-03-pricing-hold (FINAL-03 fix, see sha in ledger); earlier base 33cb9017. Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/lib/pricing/{recommend,cost-model,profitability,rules,int}.ts + FORMULAS.md
- src/modules/pricing/{service,rules}.ts (proposals, claimApply, beginAttempt, markStale)
- src/workflows/pricing/{propose,apply,alerts,cost-source,competitors,store-prices}.ts
- src/api/guards/promotion-price-floor.ts (refuseStoreCartPromotion)
- src/jobs/pricing-alerts.ts

## Invariants
- Integer minor units; margin in basis points; formulas only in lib/pricing, module rules reuse them unchanged.
- Decision: margin floor 20%, no category overrides, missing cost = breach (D-043 kept).
- Store carts cannot apply promotions that push a price under the floor; F1: an overrun already promised is honoured and alerted. Checkout start counts other live checkouts holding the code under a per-code lock, so a promotion `limit` holds before payment (B158-05, lib/checkout/promotion-hold.ts); F1 stays the backstop (campaign budgets, a session expiring mid-payment).
- Apply uses claimApply then beginAttempt, so it is one-at-a-time per proposal.

## FINAL-03 additions
- Hold: open `margin_below_minimum` or `cost_data_missing` alert = variant held in that store (`heldVariants`, HOLD_ALERT_KINDS). A live store price with no usable proposal raises `cost_data_missing` reason `no_proposal` (severity high) in `workflows/pricing/alerts.ts`; it resolves when a proposal with complete cost exists or the price is gone. A failed price-list read changes nothing (never opens, never lifts).
- Store-level alerts `refund_rate_high` (15% of orders refunded, min 20 orders, 30 days) and `shipping_cost_changed` (mean per line moves 15%, min 5 lines per window) use variant_id `_store`, hold nothing, recommend only. Thresholds in modules/pricing/rules.ts. Sources: `order` table counts and measurement_order_refund / measurement_entry (shipping_cost_minor).
- Experiment design (P012-06): `design` json (hypothesis, population from a fixed non-personal list, period max 90 days, guardrails, min evidence, stopping conditions, outcome analysis); record only, no run state. Migration 20261219120000.
- Existing stores: the first alert run after deploy holds every priced variant that has no proposal (intended, lead DEC missing cost = breach).
- IR-W2-273 fixes: L1 no_proposal alerts stay per variant x region but share ONE store exception (subject_type `pricing_store`, dedupe `pricing:cost_data_missing:no_proposal:<store>`, evidence counts + 10 sample ids); unlinked alerts are linked on the next run if the exception port failed. L3 refund rate counts orders created in `[now-45d, now-15d)` (REFUND_LAG_DAYS 15; `refundRateStats(..., since, until)`, invalid window = 400 invalid_request). L4 `listPriced` reads `product_variant_price_set` links filtered by the store's price set ids in chunks of 500 (LINK_CHUNK), not every variant. L2 (500-alert page) is fixed in PR215.

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/lib/pricing` (path under apps/backend)
- Scope: src/lib/pricing src/modules/pricing src/api/guards/__tests__/promotion-price-floor
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- B122-06 margin-floor proposal; B114-03 pricing tests (property tests in pricing.property.unit.spec.ts).

## Gotchas
- L5 residual (accepted, IR-W2-273): the hold is checked at cart add, quantity raise and checkout start only. A payment started before the alert opened still completes through the Stripe webhook (/store/carts/:id/complete is webhook-only); the order is then sold at the held price. Refusing completion after payment would need a refund path, so this is not done; ops sees the open alert/exception and handles the order by hand.
- Changing FORMULAS.md requires matching test updates; property tests are slow-ish.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
