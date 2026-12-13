import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileReleasedStock } from "../lib/supplier/sync/medusa"

/**
 * Order cancelled (its reservations are released): lower the levels of its
 * supplier-owned variants back to the stored supplier stock, so units the
 * AG8-21 clamp kept for the order do not become sellable phantom stock
 * (B128-01). Failures are logged and left to the next stock sync.
 */
export default async function supplierStockRelease({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const id = event.data?.id
  if (typeof id !== "string" || !id.startsWith("order_")) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const { data } = await container
      .resolve(ContainerRegistrationKeys.QUERY)
      .graph({
        entity: "order",
        fields: ["items.variant_id"],
        filters: { id },
      })
    const variantIds = ((data[0] as any)?.items ?? [])
      .map((i: any) => i?.variant_id)
      .filter((v: unknown): v is string => typeof v === "string")
    const changed = await reconcileReleasedStock(container, variantIds)
    if (changed.length)
      logger.info(
        `supplier-stock-release: lowered ${changed.length} variant level(s) after ${id}`
      )
  } catch (e) {
    logger.warn(
      `supplier-stock-release: ${id} not reconciled (${(e as Error)?.name ?? "error"})`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.canceled",
  context: { subscriberId: "ac-supplier-stock-release" },
}
