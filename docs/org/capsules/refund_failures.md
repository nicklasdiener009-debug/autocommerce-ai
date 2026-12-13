---
name: refund_failures
description: Stripe refund failure events (refund.failed, charge.refund.updated) parsing and handling.
---
# Capsule: refund_failures
Last verified: de2e7ad (megamerge, task/B143-01-megamerge). Paths under apps/backend/.

## Entry points and key files
- src/modules/stripe-checkout/refund-events.ts (REFUND_EVENT_TYPES, refundFailureFromEvent; pure parsing)
- src/api/guards/stripe-webhook.ts (routes the events), src/workflows/post-purchase/flows.ts (refund execute)
- src/lib/finance/chargebacks.ts (separate: chargeback entries)

## Invariants
- Failed or canceled refund status from refund.failed, refund.updated or charge.refund.updated yields a ProviderRefundFailure; other statuses are ignored.
- Parsing has no I/O; every branch is unit-tested.
- Owner to-do: the Stripe webhook must subscribe refund.failed and charge.refund.updated.

## Test commands
- `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/stripe-checkout` (wrap with `scripts/org/quiet.sh`)
- Spec: src/modules/stripe-checkout/__tests__/refund-events.unit.spec.ts

## Gotchas
- Stripe is TEST mode only. See capsule payments_stripe.
