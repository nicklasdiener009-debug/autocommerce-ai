import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { AcEvent } from "../lib/ops/events"
import { formatLog } from "../lib/log"
import { releaseShippedReservations } from "../lib/supplier-orders/release-shipped"

/**
 * B157-03 (G2): a supplier parcel was recorded or changed status. Consumes
 * the Medusa reservations of the shipped units (no Medusa fulfilment exists
 * for supplier parcels). State is the truth: the supplier orders and their
 * parcels are read again; the event only names the order. Idempotent, so the
 * delivered event and replays are no-ops. A failure is logged and rethrown
 * so the bus retries.
 */
export default async function supplierShipmentRelease({
  event,
  container,
}: SubscriberArgs<AcEvent>) {
  const order_id = event.data?.entity?.order_id
  const store_id = event.data?.store_id
  if (typeof order_id !== "string" || typeof store_id !== "string") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const consumed = await releaseShippedReservations(
      container as any,
      store_id,
      order_id
    )
    if (consumed.length)
      logger.info(
        formatLog("supplier", "reservation.consumed_by_shipment", {
          order_id,
          reservations: consumed.length,
        })
      )
  } catch (e) {
    logger.error(
      formatLog("supplier", "reservation.consume_failed", {
        order_id,
        code: (e as Error)?.name ?? "error",
      })
    )
    throw e
  }
}

export const config: SubscriberConfig = {
  event: ["ac.shipment.updated", "ac.shipment.delivered"],
  context: { subscriberId: "ac-supplier-shipment-release" },
}
