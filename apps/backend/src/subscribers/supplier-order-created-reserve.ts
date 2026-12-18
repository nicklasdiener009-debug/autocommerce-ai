import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { AcEvent } from "../lib/ops/events"
import { formatLog } from "../lib/log"
import { reReserveRoutedLines } from "../lib/supplier-orders/release-cancelled"

/**
 * IR-W2-172 M1: a supplier order was created. When it is a re-route of a line
 * whose reservation was released after a supplier cancel (B156-01), the line
 * is reserved for the order again, so the unit cannot be sold twice. A first
 * generation finds the checkout's reservations and changes nothing.
 * Idempotent; a failure is logged and rethrown so the bus retries.
 */
export default async function supplierOrderCreatedReserve({
  event,
  container,
}: SubscriberArgs<AcEvent>) {
  const supplier_order_id = event.data?.entity?.supplier_order_id
  const store_id = event.data?.store_id
  if (typeof supplier_order_id !== "string" || typeof store_id !== "string")
    return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const lines = await reReserveRoutedLines(
      container as any,
      store_id,
      supplier_order_id
    )
    if (lines.length)
      logger.info(
        formatLog("supplier", "reservation.restored_on_reroute", {
          supplier_order_id,
          lines: lines.length,
        })
      )
  } catch (e) {
    logger.error(
      formatLog("supplier", "reservation.restore_failed", {
        supplier_order_id,
        code: (e as Error)?.name ?? "error",
      })
    )
    throw e
  }
}

export const config: SubscriberConfig = {
  event: "ac.supplier_order.created",
  context: { subscriberId: "ac-supplier-order-created-reserve" },
}
