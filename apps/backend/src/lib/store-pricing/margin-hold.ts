import { PRICING_MODULE } from "../../modules/pricing"
import type PricingModuleService from "../../modules/pricing/service"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch"
import type StoreLaunchModuleService from "../../modules/store-launch/service"

type Scope = { resolve<T = unknown>(key: string): T }

/**
 * FINAL-03 margin-floor hold. A variant with an open margin or cost alert
 * (HOLD_ALERT_KINDS) in the store behind `sales_channel_id` is not for sale
 * there: cart adds and quantity raises answer 409 product_not_available, and
 * checkout start answers item_unavailable (400, like any unavailable item). The hold ends when the alert
 * run resolves the alert; the linked ops exception stays open for a person.
 * A channel without a store profile has no pricing alerts, so nothing is
 * held. Any read error propagates (the caller refuses: fail closed).
 */
export async function heldVariantIds(
  scope: Scope,
  sales_channel_id: string | null | undefined,
  variant_ids: string[]
): Promise<Set<string>> {
  if (!sales_channel_id || !variant_ids.length) return new Set()
  const store = await scope
    .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
    .findStoreByChannel(sales_channel_id)
  if (!store) return new Set()
  const held = await scope
    .resolve<PricingModuleService>(PRICING_MODULE)
    .heldVariants(store.id, variant_ids)
  return new Set(held)
}
