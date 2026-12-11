# AG-009-04 brief: order operations orchestration, sweep jobs and fulfilment notifications

Status: authoritative
Owner: CEO

Stage PROMPT-009 (owner prompt sections 15, 20, 26). Rules: [common](AG-0915-00-common-rules.md) and [wave 2 addendum](AG-0915-W2-common-addendum.md). Risk: high. Reviewer: Opus. Checklist rows: P009-02, P009-19, P009-20.

## Goal
Paid orders flow automatically and recoverably from payment verified to routing, submission and shipment sync, and customers get correct, never duplicated fulfilment notices.

## Contract
Sections 1-3, 2.4 (events), 4.1-4.5 (you call `supplier_order` through its service and `src/workflows/supplier-orders` flows; you do not change them), 4.6, 4.8 (notifications), 6.1, 11.

## Owned paths
`apps/backend/src/modules/order-ops/` (model `order_ops` per order with state from `src/lib/order-ops/states.ts`, processed_event dedupe), `apps/backend/src/workflows/order-ops/`, `apps/backend/src/subscribers/order-ops-*.ts`, `apps/backend/src/jobs/order-ops-*.ts`, `apps/backend/src/jobs/supplier-order-sweep.ts`, `apps/backend/src/api/admin/ac/order-ops/`, fulfilment templates as new files under `apps/backend/src/modules/notifications/templates/fulfilment/` (no other change to that module), `integration-tests/http/order-ops.spec.ts`.

## Deliverables
1. Payment verified only from the signed Stripe webhook capture (or Medusa's captured payment state), never a redirect. Subscriber on order placed/payment captured creates `order_ops` idempotently.
2. Orchestration: verified → routing → submission → shipment sync, each step idempotent and resumable after a crash (test by killing between steps); exceptions on every stuck state.
3. Jobs: `supplier-order-sweep` runs `sweepExpiredSubmissions` and retries `pending_exception` items, bounded per run; an `order-ops` sweep resumes stalled orders. Both bounded and safe to run concurrently (advisory lock or row lock).
4. Notifications nl-NL, de-DE, en for shipped, partially shipped, delayed, delivered; sent through the existing mail path only after governance `customer_message.send`; dedupe key per order and event, never two sends. No real sends: tests use the existing test transport.
5. Tests: unit, module, HTTP spec covering duplicate webhooks, crash-resume, concurrent sweeps.

## Out of scope
Refunds and returns (AG-009-03), changing supplier-order code.
