import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { AcEvent } from "../lib/ops/events"
import { recordSupplierCost } from "../workflows/finance/producers"

export const SUPPLIER_ORDER_ACCEPTED_EVENT = "ac.supplier_order.accepted"

/**
 * Ledger producer for supplier cost (commerce-operations.md 4.7, finding
 * F-03): when a supplier order is accepted (AG-009-01), records its
 * confirmed cost as one `supplier_cost` entry, idempotent per supplier
 * order. The supplier order is read again from its module (state is the
 * truth, contract 2.4); the event only names it.
 */
export default async function financeLedgerSupplierCost({
  event,
  container,
}: SubscriberArgs<AcEvent>) {
  const data = event.data
  const supplier_order_id = data?.entity?.supplier_order_id
  const store_id = data?.store_id
  if (typeof supplier_order_id !== "string" || !supplier_order_id) return
  if (typeof store_id !== "string" || !store_id) return
  await recordSupplierCost(
    container,
    { supplier_order_id, store_id, occurred_at: data.occurred_at },
    SUPPLIER_ORDER_ACCEPTED_EVENT
  )
}

export const config: SubscriberConfig = {
  event: SUPPLIER_ORDER_ACCEPTED_EVENT,
  context: { subscriberId: "ac-finance-ledger-supplier-cost" },
}
