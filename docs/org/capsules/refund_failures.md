---
name: refund_failures
description: Refund re-check against fresh payment facts and Stripe refund.failed reversal with ledger correction.
---
# Capsule: refund_failures
Last verified: 25b62ef1 (branch task/B134-09 on task/B132-02 46975f7, unmerged). Paths are under apps/backend/ unless they start with docs/.

## Entry points and key files
- src/modules/stripe-checkout/refund-events.ts (pure parser: REFUND_EVENT_TYPES, refundFailureFromEvent)
- src/api/guards/stripe-webhook.ts:111@25b62ef1 refund events handled here (Medusa's route does not)
- src/workflows/post-purchase/flows.ts:957@25b62ef1 handleProviderRefundFailure; reversal ledger correction helper next to it
- src/modules/post-purchase/service.ts:1026@25b62ef1 findRefundForProvider; :1057 reverseSucceededRefund; :1120 markRefundLedgerReversed; :1162 countProviderReversals; :714@46975f7 B132-02 amount re-check
- src/lib/post-purchase/refunds.ts REVERSED_CODE = provider_refund_failed
- docs/architecture/first-shopping-journey.md (refund events note); capsules payments_stripe, finance_ledger

## Invariants
- B132-02: every refund submission re-checks the amount against fresh payment facts under the order lock before anything goes to Stripe (money may have been refunded elsewhere).
- Events: refund.failed, refund.updated / charge.refund.updated with status failed or canceled. Parsing returns undefined (not a refund event), null (nothing to do) or the failure.
- Webhook records a failure before answering 200; any error answers 500, the claim is released and Stripe redelivers.
- succeeded -> failed only on the provider's word (outside the generic state machine; succeeded stays terminal for all other callers). Idempotent per provider refund; safe out of order.
- On reversal: critical refund_failed exception (dedupe per provider refund), append-only reversing ledger correction (idempotent key per entry), then the ledger link is dropped. The link stays until the correction is written (IR-W2-136 M1); webhook, reconcile sweep, retry and cancel all finish a pending correction.
- A booking after a reversal uses a new ledger key (countProviderReversals); the first booking keeps the old key.
- The failed request keeps its amount committed until an admin retries (new attempt, new keys) or cancels.
- Unknown refund, other attempt or other state: logged, no change.

## Test commands
- Unit: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/stripe-checkout/__tests__/refund-events.unit.spec.ts src/workflows/post-purchase/__tests__/flows.unit.spec.ts`
- HTTP: `cd apps/backend && TEST_TYPE=integration:http NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" npx jest --runInBand --forceExit integration-tests/http/post-purchase.spec.ts`

## Unmerged branches that change this module
- task/B132-02 46975f7, task/B134-09 45ab6d4 + 25b62ef1 (IR-W2-136 fix; delta review B137-15 pending).

## Gotchas
- Owner to-do at launch: the Stripe webhook must subscribe refund.failed and charge.refund.updated.
- Stripe TEST mode only; never live keys.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
