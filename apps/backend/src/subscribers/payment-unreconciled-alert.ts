import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { alertUnreconciled } from "../modules/notifications/container"

export const PAYMENT_UNRECONCILED_EVENT = "ac.payment.unreconciled"

/**
 * Operator alert for a captured payment without an order
 * (docs/architecture/order-notifications.md section 2). Payload
 * { cart_id, payment_session_id }; emitted by the checkout paths (AG-003-04)
 * and raised by the detection job. One alert per payment session.
 */
export default async function paymentUnreconciledAlert({
  event,
  container,
}: SubscriberArgs<{ cart_id?: string; payment_session_id?: string }>) {
  const id = event.data?.payment_session_id
  if (typeof id !== "string") {
    return
  }
  await alertUnreconciled(container, id, "event")
}

export const config: SubscriberConfig = {
  event: PAYMENT_UNRECONCILED_EVENT,
  context: { subscriberId: "ac-payment-unreconciled-alert" },
}
