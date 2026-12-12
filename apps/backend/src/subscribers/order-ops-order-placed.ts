import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { orderOpsDeps } from "../workflows/order-ops/deps"
import { ingestOrder } from "../workflows/order-ops/flows"

/**
 * Starts order operations for a placed order (AG-009-04). `order.placed` is
 * emitted by cart completion, which in this store runs only from the
 * signature-verified Stripe webhook; payment is still re-checked from
 * Medusa's captured payment before anything moves. Idempotent per order;
 * errors never reach Medusa (the sweep resumes).
 */
export default async function orderOpsOrderPlaced({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const orderId = event.data?.id
  if (typeof orderId !== "string" || !orderId.startsWith("order_")) return
  await ingestOrder(orderOpsDeps(container), { order_id: orderId }).catch(
    () => undefined
  )
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "ac-order-ops-order-placed" },
}
