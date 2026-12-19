---
name: pricing_floor
description: Price recommendation, margin floor, proposals/apply, promotion floor guard.
---
# Capsule: pricing_floor
Last verified: 33cb9017 (PR 120 head, branch claude/prompt-009-015-wave-2c). Paths are under apps/backend/ unless they start with apps/.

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

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/lib/pricing` (path under apps/backend)
- Scope: src/lib/pricing src/modules/pricing src/api/guards/__tests__/promotion-price-floor
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- B122-06 margin-floor proposal; B114-03 pricing tests (property tests in pricing.property.unit.spec.ts).

## Gotchas
- Changing FORMULAS.md requires matching test updates; property tests are slow-ish.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
