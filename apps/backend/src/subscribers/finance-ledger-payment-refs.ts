import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import {
  recordOrderPaymentRefs,
  recordPaymentRefs,
} from "../workflows/finance/producers"

export const PAYMENT_REF_EVENTS = [
  "order.placed",
  "payment.captured",
  "payment.refunded",
] as const

/**
 * Ledger producer for customer-money references (commerce-operations.md
 * 4.7, finding F-03): writes one `customer_capture_ref` per Medusa capture
 * and one `customer_refund_ref` per Medusa refund, idempotent per capture or
 * refund id. `order.placed` covers payments captured during cart
 * completion (no `payment.captured` is emitted then); the payment events
 * cover later captures and refunds. Each run records every reference of the
 * order, so a lost event is caught up by the next one.
 */
export default async function financeLedgerPaymentRefs({
  event,
  container,
}: SubscriberArgs<{ id?: string }>) {
  const id = event.data?.id
  if (typeof id !== "string" || !id) return
  if (event.name === "order.placed")
    await recordOrderPaymentRefs(container, id, event.name)
  else await recordPaymentRefs(container, id, event.name)
}

export const config: SubscriberConfig = {
  event: [...PAYMENT_REF_EVENTS],
  context: { subscriberId: "ac-finance-ledger-payment-refs" },
}
