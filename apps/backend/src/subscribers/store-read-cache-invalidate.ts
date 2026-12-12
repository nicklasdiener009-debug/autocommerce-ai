import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import { storeReadCache } from "../api/guards/store-read-cache"

/**
 * Clears the catalogue read cache (AG-015-46) whenever something a product
 * read shows may have changed: publish and unpublish (product status and
 * channel links both emit `product.updated`), variants, price list prices,
 * stock levels and reservations, channels, regions, categories, collections
 * and translations. The Redis event bus hands each event to one process, so
 * the cache bumps a shared counter that every process checks (at most 1 s
 * later). A failure is logged and never reaches Medusa; the TTL (30 s at
 * most) still bounds staleness.
 */
export const STORE_READ_CACHE_EVENTS = [
  "product.created",
  "product.updated",
  "product.deleted",
  "product-variant.created",
  "product-variant.updated",
  "product-variant.deleted",
  "product-option.updated",
  "product-category.created",
  "product-category.updated",
  "product-category.deleted",
  "product-collection.created",
  "product-collection.updated",
  "product-collection.deleted",
  "product-tag.updated",
  "product-type.updated",
  "price-list.created",
  "price-list.updated",
  "price-list.deleted",
  "price-list.prices_added",
  "price-list.prices_updated",
  "price-list.prices_removed",
  "inventory-item.created",
  "inventory-item.updated",
  "inventory-item.deleted",
  "inventory-level.created",
  "inventory-level.updated",
  "inventory-level.deleted",
  "reservation-item.created",
  "reservation-item.updated",
  "reservation-item.deleted",
  "sales-channel.updated",
  "sales-channel.deleted",
  "region.created",
  "region.updated",
  "region.deleted",
  "tax-rate.created",
  "tax-rate.updated",
  "tax-rate.deleted",
  "tax-region.created",
  "tax-region.updated",
  "tax-region.deleted",
  "store.updated",
  "translation.created",
  "translation.updated",
  "translation.deleted",
] as const

export default async function storeReadCacheInvalidate({
  event,
  container,
}: SubscriberArgs<unknown>) {
  try {
    await storeReadCache().invalidate()
  } catch {
    try {
      ;(container.resolve(ContainerRegistrationKeys.LOGGER) as any).warn(
        formatLog("store-read-cache", "store_read_cache.invalidate_failed", {
          event: event?.name,
        })
      )
    } catch {
      // Never fail the event.
    }
  }
}

export const config: SubscriberConfig = {
  event: [...STORE_READ_CACHE_EVENTS],
  context: { subscriberId: "ac-store-read-cache-invalidate" },
}
