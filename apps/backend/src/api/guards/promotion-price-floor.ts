import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STORE_LAUNCH_MODULE } from "../../modules/store-launch/setup"
import type StoreLaunchModuleService from "../../modules/store-launch/service"
import { BELOW_STORE_PRICE_CODE } from "../../lib/store-pricing/price-floor"
import { storeChannel } from "../../lib/store-pricing"

export const STORE_PROMOTION_BLOCKED_MESSAGE =
  "Promotion codes cannot be used in this shop right now"

type Query = {
  graph: (c: Record<string, unknown>) => Promise<{ data: any[] }>
}

/**
 * AG-007-20b (owner decision 2026-12-12): promotions are blocked on store
 * carts for now. `POST /store/carts/:id/promotions` on a cart in a store's
 * sales channel is refused before Medusa applies anything, with the same 409
 * `below_store_price` as checkout start. Carts in other channels are
 * untouched. Checkout start keeps its own floor check (AG-007-20).
 */
export async function refuseStoreCartPromotion(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const query = req.scope.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as Query
    const { data } = await query.graph({
      entity: "cart",
      fields: ["id", "sales_channel_id"],
      filters: { id: req.params.id },
    })
    const channel: string | null = data[0]?.sales_channel_id ?? null
    const stores = await req.scope
      .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
      .listStores()
    if (channel && stores.some((s) => s.sales_channel_id === channel)) {
      res.status(409).json({
        code: BELOW_STORE_PRICE_CODE,
        message: STORE_PROMOTION_BLOCKED_MESSAGE,
      })
      return
    }
  } catch {
    // Fail closed.
    res.status(500).json({ code: "unexpected", message: "Unexpected error" })
    return
  }
  next()
}

/**
 * B133-01: `POST /store/carts` and `POST /store/carts/:id` also accept
 * `promo_codes`, which Medusa applies without passing the promotions route,
 * so `refuseStoreCartPromotion` alone could be bypassed. A non-empty
 * `promo_codes` is refused the same way (409 `below_store_price`) when the
 * cart's channel is a store's, and when no channel resolves on create (the
 * key has several or none and the body names none). An empty list or no
 * field passes. Lookup errors fail closed (500).
 */
export async function refuseStoreCartPromoCodesInBody(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const codes = body.promo_codes
  if (codes === undefined || (Array.isArray(codes) && codes.length === 0)) {
    next()
    return
  }
  try {
    let channel: string | null = null
    if (req.params?.id) {
      const query = req.scope.resolve(
        ContainerRegistrationKeys.QUERY
      ) as unknown as Query
      const { data } = await query.graph({
        entity: "cart",
        fields: ["id", "sales_channel_id"],
        filters: { id: req.params.id },
      })
      if (!data[0]) {
        // Unknown cart: Medusa answers 404 itself.
        next()
        return
      }
      channel = data[0].sales_channel_id ?? null
    } else {
      channel =
        typeof body.sales_channel_id === "string"
          ? body.sales_channel_id
          : (storeChannel(
              (
                req as {
                  publishable_key_context?: { sales_channel_ids?: string[] }
                }
              ).publishable_key_context?.sales_channel_ids
            ).channel ?? null)
    }
    const stores = await req.scope
      .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
      .listStores()
    if (!channel || stores.some((s) => s.sales_channel_id === channel)) {
      res.status(409).json({
        code: BELOW_STORE_PRICE_CODE,
        message: STORE_PROMOTION_BLOCKED_MESSAGE,
      })
      return
    }
  } catch {
    res.status(500).json({ code: "unexpected", message: "Unexpected error" })
    return
  }
  next()
}
