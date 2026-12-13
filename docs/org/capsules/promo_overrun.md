---
name: promo_overrun
description: Promotion usage-limit pre-check at checkout start and honoured paid overrun with ops alert.
---
# Capsule: promo_overrun
Last verified: 2bbfd5d0 (branch task/B126-02, unmerged). Paths are under apps/backend/ unless they start with docs/.

## Entry points and key files
- src/lib/checkout/promotion-limit.ts (pure: usageNeeds mirrors Medusa 2.23.1 registerUsage; PROMOTION_LIMIT_CODE promotion_limit_reached; cart fields)
- src/lib/checkout/promotion-overrun.ts (overrunNeeds, grantRoom, honourPaidOverrun wrapper, MAX_GRANT_ATTEMPTS 5, recordOverrun in ops_alert_kv prefix promo_overrun:)
- src/workflows/hooks/promotion-usage-overrun.ts (installs the wrapper on the promotion module service at startup)
- src/api/store/ac/checkout/[cart_id]/start/route.ts pre-check (409 promotion_limit_reached)
- src/lib/alerts/rules.ts rule promotion_overrun (SEV2); types.ts, medusa.ts
- docs/operations/observability.md

## Invariants
- Decision F1 (coordinator 12 Dec): a paid order whose promotion ran over its limit is honoured at the paid price, never refunded, and alerted.
- Pre-check: checkout start refuses (409) a cart whose promotion or campaign budget has no room left, reading counters fresh from the promotion module. Covers promotion limit, campaign budget usage, spend, use_by_attribute, spend_by_attribute.
- registerUsage runs only in completeCartWorkflow, and store carts complete only via the Stripe webhook after payment (/store/carts/:id/complete blocked), so a usage-limit refusal there always means a paid cart.
- On that refusal the wrapper raises the counter by exactly the missing room (or lowers the per-attribute usage row), records the overrun, then reruns Medusa's registerUsage under its row locks; retries up to 5 times for races. Every other error passes through unchanged.
- Alert promotion_overrun fires while any recorded overrun is in the window; owner ends the promotion or accepts the extra use.

## Test commands
- Unit: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/lib/checkout/__tests__/promotion-limit.unit.spec.ts src/lib/alerts/__tests__/alerts.unit.spec.ts`
- HTTP: `cd apps/backend && TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" npx jest --runInBand --forceExit integration-tests/http/promotion-usage-limit.spec.ts`

## Unmerged branches that change this module
- task/B126-02 2bbfd5d0.

## Gotchas
- usageNeeds must track Medusa's registerUsage rules; re-check on any Medusa upgrade past 2.23.1.
- The wrapper is installed on the promotion module service prototype by the workflow hook at startup.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
