# AG-009-03 brief: risk screening, returns and governed TEST refunds

Status: authoritative
Owner: CEO

Stage PROMPT-009 (owner prompt sections 21, 22, 23). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high (payments). Reviewer: Opus plus security; the lead reads the Stripe diff line by line. Checklist rows: P009-15..P009-18.

## Goal
Deterministic risk screening, a returns and cancellation workflow, and refund requests whose execution can never pay out twice or more than was captured.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) sections 1-3, 4.1 (refund and return states), 4.6, 4.7 (refund entries in the ledger), 4.8, 6.1-6.4 (`refund.execute`, budget `refund`), 11.

## Owned paths
`apps/backend/src/modules/post-purchase/` (models `refund_request`, `return_request`, `risk_assessment`, service, migration), `apps/backend/src/lib/order-ops/risk.ts` (new file only), `apps/backend/src/lib/post-purchase/`, `apps/backend/src/workflows/post-purchase/`, `apps/backend/src/api/admin/ac/post-purchase/`, `integration-tests/http/post-purchase.spec.ts`, and one new governed method in `apps/backend/src/modules/stripe-checkout/` (a new file plus the minimum export change; nothing else in that module changes).

## Deliverables
1. Risk: `assessOrderRisk(facts)` with deterministic signals only (address mismatch, velocity, high value, repeated failed payments), never sensitive characteristics; reason codes; `risk_review` routes to an exception. Tests for every signal.
2. Returns: request, approve or reject (admin user), supplier return requirements, received, refund link. The commercial policy is configurable per store and market; legal rights are not decided by code (document this).
3. Refund requests: amount ≤ captured − already refunded, checked under a row lock on the order's refund rows; idempotency key per request; approval through governance `refund.execute` with params bound (order, amount, currency, reason); budget `refund` reservation, confirmed from the Stripe result.
4. Execution: the new stripe-checkout method calls Stripe TEST only (refuse when the key is not `sk_test_`), passes the request idempotency key, and marks `succeeded` only from Stripe's refund object state; unknown outcome → `uncertain`, reconciled by lookup, never resent blindly. A ledger refund entry is written once per succeeded refund.
5. Also add the cancelled-order and pending-refund check that supplier submission needs: export `hasPendingRefund(order_id)` from your service for the lead to wire into supplier submission.
6. Tests: unit for rules, module tests for the lock (20 concurrent refund requests on one order never exceed captured), HTTP spec with Medusa's `pp_system_default` payments (Stripe calls mocked at the method boundary; no network).

## Out of scope
Live Stripe, chargebacks automation, customer messages (AG-009-04).
