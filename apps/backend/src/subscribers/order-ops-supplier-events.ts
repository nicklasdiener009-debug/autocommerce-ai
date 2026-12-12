import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { AcEvent } from "../lib/ops/events"
import { orderOpsDeps } from "../workflows/order-ops/deps"
import { onBusinessEvent, WAKE_EVENTS } from "../workflows/order-ops/flows"

/**
 * Wakes the order when its supplier order or a shipment changed
 * (contract 2.4). Dedupes on event_id in the same transaction as the
 * scheduling; errors never reach Medusa (the sweep resumes).
 */
export default async function orderOpsSupplierEvents({
  event,
  container,
}: SubscriberArgs<AcEvent>) {
  if (!event.data || typeof event.data !== "object") return
  await onBusinessEvent(orderOpsDeps(container), event.data).catch(
    () => undefined
  )
}

export const config: SubscriberConfig = {
  event: [...WAKE_EVENTS],
  context: { subscriberId: "ac-order-ops-supplier-events" },
}
