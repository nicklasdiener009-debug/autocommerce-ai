import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { AcEvent } from "../lib/ops/events"
import { formatLog } from "../lib/log"
import { releaseSupplierCancelledReservations } from "../lib/supplier-orders/release-cancelled"

/**
 * B156-01 (D1): a supplier order was cancelled. Releases the Medusa
 * reservations of the order lines that are now cancelled at every supplier
 * holding them (they never ship). State is the truth: the supplier orders are
 * read again; the event only names the order. Idempotent. A failure is logged
 * and rethrown so the bus retries.
 */
export default async function supplierOrderCancelledRelease({
  event,
  container,
}: SubscriberArgs<AcEvent>) {
  const order_id = event.data?.entity?.order_id
  const store_id = event.data?.store_id
  if (typeof order_id !== "string" || typeof store_id !== "string") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const released = await releaseSupplierCancelledReservations(
      container as any,
      store_id,
      order_id
    )
    if (released.length)
      logger.info(
        formatLog("supplier", "reservation.released_after_cancel", {
          order_id,
          lines: released.length,
        })
      )
  } catch (e) {
    logger.error(
      formatLog("supplier", "reservation.release_failed", {
        order_id,
        code: (e as Error)?.name ?? "error",
      })
    )
    throw e
  }
}

export const config: SubscriberConfig = {
  event: "ac.supplier_order.cancelled",
  context: { subscriberId: "ac-supplier-order-cancelled-release" },
}
