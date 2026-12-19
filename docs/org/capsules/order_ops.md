---
name: order_ops
description: Order operations: fulfilment progress, side states, sweep, admin cancel decisions.
---
# Capsule: order_ops
Last verified: 33cb9017 (PR 120 head, branch claude/prompt-009-015-wave-2c). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/modules/order-ops/service.ts (state rows, acquire lease, ensure, listDue, history)
- src/workflows/order-ops/{rules,flows,jobs,notices,supplier-sweep,deps}.ts
- src/jobs/order-ops-sweep.ts (every minute, gated by scheduleEnabled)
- src/subscribers/order-ops-{order-placed,supplier-events}.ts
- src/api/admin/ac/order-ops/** (status, notices, [order_id]/cancel-decision)

## Invariants
- rules.ts is pure (no I/O): progress from supplier-order trace, allowed path, notices, bounded backoff.
- One order_ops row per order; advance only via acquire() lease; never two sweepers on one order.
- Side states wait for admin or an event; the sweep never advances them.
- Cancel/refund on one order go through the order money lock (see store_api_guards).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/order-ops` (path under apps/backend)
- Scope: src/modules/order-ops src/workflows/order-ops
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- M1 (order-ops model) 9b5804ac (IR-97/100); order-status states fff2b28c (IR-104); jobs idempotency 3c9fa6c0 (IR-108); B114-08 checkout races (IR-114).

## Gotchas
- Case-insensitive cancel guard was a High (fixed db20c121). Supplier-cancelled lines count as returned for shipping refund (IR-111).
- B171-11: closing a received return with no refund goes only through flows advanceReturn -> module closeReturn (src/modules/post-purchase/service.ts), which creates the capped `customer_return` refund (key `return_close:<return>`) and closes in one transaction; module advanceReturn(closed) answers 409 close_needs_refund. Cap 0 closes refund-free. A failed refund closes nothing and opens one retry-eligible `refund_failed` exception (dedupe `return_close_refund:<return>`).

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
