import type { MedusaContainer } from "@medusajs/framework/types"
import { CheckoutError } from "../../api/store/ac/validation"
import { registry } from "../../workflows/store-registry"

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
