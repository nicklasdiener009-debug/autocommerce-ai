import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { orderOfFulfillment, orderOpsDeps } from "../workflows/order-ops/deps"
import { onManualShipment } from "../workflows/order-ops/flows"

/**
 * A shipment made in Medusa (manual fulfilment) moves order operations on
 * (B111-03, launch F-06). Only orders without supplier orders take this
 * path; the flow re-reads the shipped quantities, so a replay is a no-op.
 * Errors never reach Medusa (the sweep resumes a scheduled order).
 */
export default async function orderOpsManualShipment({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const id = event.data?.id
  if (typeof id !== "string" || !id.startsWith("ful_")) return
  try {
    const order_id = await orderOfFulfillment(
      container.resolve(ContainerRegistrationKeys.QUERY),
      id
    )
    if (!order_id) return
    await onManualShipment(orderOpsDeps(container), {
      order_id,
      fulfillment_id: id,
    })
  } catch {
    // The order stays scheduled or due; the order-ops sweep advances it.
  }
}

export const config: SubscriberConfig = {
  event: "shipment.created",
  context: { subscriberId: "ac-order-ops-manual-shipment" },
}
