import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { orderLines, reconcileReleasedStock } from "../lib/supplier/sync/medusa"

/**
 * Reservations of an order were released: lower the levels of its
 * supplier-owned variants back to the stored supplier stock, so units the
 * AG8-21 clamp kept for the order do not become sellable phantom stock
 * (B128-01). Events (B135-08):
 * - order.canceled: second layer; the admin cancel route already lowers
 *   BEFORE the release (api/guards/stock-release-cancel.ts, M1).
 * - order-edit.confirmed: an edit that removed lines or lowered quantities
 *   released their reservations.
 * Idempotent (a replay finds nothing to lower). A failure is logged at error
 * level; the backstop job ac-supplier-stock-release-sweep retries every few
 * minutes and records a job failure alert if it cannot (M2).
 */
export default async function supplierStockRelease({
  event,
  container,
}: SubscriberArgs<{ id?: string; order_id?: string }>) {
  const id = event.data?.order_id ?? event.data?.id
  if (typeof id !== "string" || !id.startsWith("order_")) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const { variantIds } = await orderLines(container, id)
    const changed = await reconcileReleasedStock(container, variantIds)
    if (changed.length)
      logger.info(
        `supplier-stock-release: lowered ${changed.length} variant level(s) after ${id}`
      )
  } catch (e) {
    logger.error(
      `supplier-stock-release: ${id} not reconciled (${(e as Error)?.name ?? "error"}); sweep job retries`
    )
  }
}

export const config: SubscriberConfig = {
  event: ["order.canceled", "order-edit.confirmed"],
  context: { subscriberId: "ac-supplier-stock-release" },
}
