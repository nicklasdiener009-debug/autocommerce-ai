import type { MedusaContainer } from "@medusajs/framework/types"
import { CheckoutError } from "../../api/store/ac/validation"
import { registry } from "../../workflows/store-registry"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch/setup"
import type StoreLaunchModuleService from "../../modules/store-launch/service"

export const STORE_NOT_ACTIVE_CODE = "store_not_active"

/**
 * 409 `store_not_active` when the cart's sales channel belongs to a store
 * registry entry that is paused or archived (AG-014-02). A channel without
 * an entry (demo and legacy stores) is unaffected. Fails closed on lookup
 * errors only through the caller's generic 500 handling.
 */
export async function assertStoreActive(
  scope: Pick<MedusaContainer, "resolve">,
  salesChannelId: unknown
): Promise<void> {
  if (typeof salesChannelId !== "string" || !salesChannelId) return
  const entry = await registry(scope as MedusaContainer).findEntryByChannel(
    salesChannelId
  )
  if (entry && (entry.status === "paused" || entry.status === "archived")) {
    throw new CheckoutError(
      STORE_NOT_ACTIVE_CODE,
      "This store is not accepting orders",
      409
    )
  }
}

/**
 * B133-01: a store sells in its own market only (store_profile.market). Store
 * prices are region-less, so a cart switched to another market's region
 * would sell the store's goods there at its own price, VAT and shipping
 * assumptions. 400 `unsupported_country` then. A channel without a store
 * profile (demo and legacy stores) is unaffected.
 */
export async function assertCartInStoreMarket(
  scope: Pick<MedusaContainer, "resolve">,
  salesChannelId: unknown,
  regionCountry: string
): Promise<void> {
  if (typeof salesChannelId !== "string" || !salesChannelId) return
  const stores = (scope.resolve as (k: string, o?: unknown) => unknown)(
    STORE_LAUNCH_MODULE,
    { allowUnregistered: true }
  ) as Pick<StoreLaunchModuleService, "findStoreByChannel"> | undefined
  if (!stores) return
  const profile = await stores.findStoreByChannel(salesChannelId)
  if (profile && profile.market !== regionCountry) {
    throw new CheckoutError("unsupported_country", "Market not supported", 400)
  }
}
