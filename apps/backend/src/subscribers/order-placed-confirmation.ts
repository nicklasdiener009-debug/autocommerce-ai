import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { sendOrderConfirmation } from "../modules/notifications/container"

/**
 * Guest order confirmation (docs/architecture/order-notifications.md
 * section 2). `order.placed` is emitted by Medusa's cart completion, which in
 * this store only runs from the signature-verified Stripe webhook (store
 * cart completion is blocked). The dispatcher re-checks that the payment was
 * captured before sending. Errors never propagate: the order is unaffected
 * and the retry job takes over.
 */
export default async function orderPlacedConfirmation({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const orderId = event.data?.id
  if (typeof orderId !== "string" || !orderId.startsWith("order_")) {
    return
  }
  await sendOrderConfirmation(container, orderId)
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "ac-order-placed-confirmation" },
}
