import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MedusaStoreRequest,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../log"

/**
 * One Medusa store, one price per storefront (PROMPT-007 spike, option A).
 * EXPERIMENT: not approved as a design. A store's prices live in an `override`
 * price list with the rule `sales_channel_id`.
 */

type PricedStoreRequest = MedusaStoreRequest & {
  pricingContext?: Record<string, unknown>
}

/**
 * Medusa prices cart items with the cart's sales channel, but product pages
 * without one. This adds the channel of the publishable key, so the page shows
 * the price the cart charges. It must run after Medusa's `setPricingContext`,
 * which leaves `pricingContext` unset when no price was requested.
 *
 * A key with several channels does not name one store. It is never guessed:
 * the channel is left out (base price, as without this middleware) and logged.
 */
export function addStoreToPricingContext(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  const { pricingContext, publishable_key_context } = req as PricedStoreRequest
  if (pricingContext) {
    const channels = new Set(publishable_key_context.sales_channel_ids)
    if (channels.size === 1) {
      pricingContext.sales_channel_id = [...channels][0]
    } else {
      req.scope.resolve(ContainerRegistrationKeys.LOGGER).warn(
        formatLog("store-pricing", "store_price.ambiguous_key", {
          sales_channels: channels.size,
        })
      )
    }
  }
  next()
}

/**
 * A cart stays in the store it was created in. Medusa would accept another
 * channel without repricing the lines or checking the publishable key.
 */
export function rejectSalesChannelChange(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = req.body as Record<string, unknown> | undefined
  if (body?.sales_channel_id !== undefined) {
    res.status(400).json({
      code: "sales_channel_not_allowed",
      message: "The sales channel of a cart cannot be changed",
    })
    return
  }
  next()
}
