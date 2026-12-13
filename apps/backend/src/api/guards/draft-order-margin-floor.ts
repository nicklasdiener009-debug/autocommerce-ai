import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import {
  BELOW_STORE_PRICE_CODE,
  PRICE_FLOOR_CART_FIELDS,
  loadPriceFloorInput,
} from "../../lib/store-pricing/price-floor"
import { checkCheckoutMarginFloor } from "../../workflows/pricing/checkout-margin"

export const DRAFT_ORDER_CONVERT_PATH =
  "/admin/draft-orders/:id/convert-to-order"

export const DRAFT_ORDER_BELOW_FLOOR_MESSAGE =
  "This draft order is below the margin floor or a product has no cost data; change the prices or add cost data first"

type Query = {
  graph: (c: Record<string, unknown>) => Promise<{ data: any[] }>
}

/**
 * B140-08: an admin draft order becomes a real order only through
 * POST /admin/draft-orders/:id/convert-to-order (workflow runs by hand are
 * refused, rejectManualWorkflowRuns). Before that, the draft's lines at
 * their net prices must keep the margin floor exactly as a cart at checkout
 * start does (checkCheckoutMarginFloor): its store's cost data in a store
 * channel, otherwise every store that sells the variant; missing cost is a
 * breach. Refused with 409 `below_store_price`; nothing is converted. Any
 * read error fails closed (500). An unknown id passes on, so Medusa answers
 * its own 404.
 */
export async function refuseDraftOrderBelowMarginFloor(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const query = req.scope.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as Query
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", ...PRICE_FLOOR_CART_FIELDS],
      filters: { id: req.params.id },
    })
    const order = data[0]
    if (order) {
      const input = await loadPriceFloorInput(req.scope, order)
      const refusal = await checkCheckoutMarginFloor(
        req.scope,
        input,
        new Date(),
        "draft_order"
      )
      if (refusal) {
        req.scope.resolve(ContainerRegistrationKeys.LOGGER).warn(
          formatLog("draft_order", "convert.below_margin_floor", {
            order_id: order.id,
            variant_id: refusal.variant_id,
            reason: refusal.reason,
          })
        )
        res.status(409).json({
          code: BELOW_STORE_PRICE_CODE,
          message: DRAFT_ORDER_BELOW_FLOOR_MESSAGE,
        })
        return
      }
    }
  } catch {
    // Fail closed.
    res.status(500).json({ code: "unexpected", message: "Unexpected error" })
    return
  }
  next()
}
