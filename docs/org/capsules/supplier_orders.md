---
name: supplier_orders
description: Supplier order creation, trace, connector calls, manual intervention.
---
# Capsule: supplier_orders
Last verified: b6416150 + main 28ae887e merge (PR 132 branch task/B157-03-supplier-reservation-release). Paths are under apps/backend/ unless they start with apps/.

## Entry points and key files
- src/modules/supplier-order/service.ts (createFromRouting, getSupplierOrder, listScoped, getTrace)
- src/workflows/supplier-orders/{flows,steps,sources}.ts
- src/jobs/supplier-order-sweep.ts
- src/api/store/supplier-orders, src/api/admin/ac/supplier-orders/**
- src/lib/supplier/ (connectors, orchestrator)

## Invariants
- Idempotency key per order line set; duplicate event never creates a second supplier order.
- Connector calls capped per supplier order, then manual intervention (contract 4.4).
- Everything scoped by store_id; reads without store_id are refused.
- Events ac.supplier_order.* are emitted from the service with the idempotency key.
- A line cancelled at every supplier holding it releases its Medusa reservation once (subscriber supplier-order-cancelled-release, lib/supplier-orders/release-cancelled.ts, B156-01). Only a line cancelled for its whole ordered quantity (supplierCancelledQuantities) and held by no non-cancelled supplier order; the supplier orders are read again under the inventory-item lock before the delete, so a generation created meanwhile keeps the reservation (PR 132 fix round, 19 Dec).
- A re-routed line (new generation after a cancel) is reserved again once (subscriber supplier-order-created-reserve, IR-W2-172 M1).
- A recorded supplier parcel consumes its lines' Medusa reservations per line, state based (reservation <= (line qty - shipped units) x required qty), level first under the item lock (subscriber supplier-shipment-release on ac.shipment.updated/delivered, lib/supplier-orders/release-shipped.ts + consumeReservations in lib/supplier/sync/medusa.ts, B157-03). No Medusa fulfilment is created.
- A parcel on a cancellation_requested or bought-then-cancelled supplier order raises one cancellation_conflict/shipment_after_cancel (holds refunds); a local cancel before purchase raises nothing (B156-01).

## Test commands
- Targeted: `cd apps/backend && TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand src/modules/supplier-order` (path under apps/backend)
- Scope: src/modules/supplier-order src/workflows/supplier-orders
- Typecheck/lint: `cd apps/backend && pnpm typecheck && pnpm lint`; wrap noisy runs with `scripts/org/quiet.sh`.

## Unmerged branches that change this module
- Supplier-cancel path 2ecfd92c (IR-92/99), B121-05 stack; B111-01 cancel path.

## Gotchas
- Cancelled lines feed order_ops, finance (cost reversal) and inventory (reservation release); change them together.
- Journey test: integration-tests/http/money-journey-e2e.spec.ts (B156-01).
- Supplier outage (B167-04, src/lib/supplier/outage.ts): order-ops stepSubmission skips the connector while the supplier is in outage (uncounted wait `supplier_outage`); the outage watch job lowers stock and alerts. The watch degrades a supplier only under its stock run lock (syncLockKey(id,"stock"), skipped as `busy` when a run holds it) and re-reads the supplier inside the lock (IR-W2-207). It writes through InventoryPort.lowerLevels, which re-reads level and reserved under Medusa's per inventory item lock and only lowers to max(target, reserved), and it renews the stock run lease before each batch of 200 offers; a lost lease stops it (IR-W2-217 L1/L2, B185-05).
- Refund gate (IR-263, assertSupplierSubmissionAllowed gets the supplier order): a succeeded refund blocks (`refund_settled`) only when it covers every line of the supplier order or the whole payment; goodwill and refunds too small for a line never block; partial coverage or no line link that could reach a line -> 409 `refund_review` + ops exception `supplier_refund_review:<so id>`. Pure rule: lib/post-purchase/supplier-gate.ts refundCoverage.

## Update rule
- Whoever changes this module updates this file and bumps Last verified to their head sha.
