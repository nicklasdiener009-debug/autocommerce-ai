import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateCartPromotionsWorkflow } from "@medusajs/medusa/core-flows"
import {
  BELOW_STORE_PRICE_CODE,
  BELOW_STORE_PRICE_MESSAGE,
  PRICE_FLOOR_CART_FIELDS,
  evaluatePriceFloor,
  loadPriceFloorInput,
} from "../../lib/store-pricing/price-floor"

/**
 * AG-007-20b: `POST /store/carts/:id/promotions` refuses early, with the same
 * 409 `below_store_price` that checkout start returns, when the promotion
 * would push a line below the store price floor. Medusa applies the codes
 * first, so after a successful apply the guard re-reads the cart, runs the
 * unchanged floor rule, and on a refusal removes the codes it just added.
 */
export async function refuseBelowFloorPromotion(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const original = res.json.bind(res)
  const codes = Array.isArray((req.body as any)?.promo_codes)
    ? ((req.body as any).promo_codes as string[])
    : []
  res.json = ((body: unknown) => {
    if (res.statusCode >= 400 || codes.length === 0) return original(body)
    void (async () => {
      try {
        const query = req.scope.resolve(
          ContainerRegistrationKeys.QUERY
        ) as unknown as {
          graph: (c: Record<string, unknown>) => Promise<{ data: any[] }>
        }
        const { data } = await query.graph({
          entity: "cart",
          fields: ["id", ...PRICE_FLOOR_CART_FIELDS],
          filters: { id: req.params.id },
        })
        const cart = data[0]
        const refusal = cart
          ? evaluatePriceFloor(await loadPriceFloorInput(req.scope, cart))
          : null
        if (!refusal) return original(body)
        await updateCartPromotionsWorkflow(req.scope).run({
          input: {
            cart_id: req.params.id,
            promo_codes: codes,
            action: "remove",
          } as never,
        })
        res.status(409)
        return original({
          code: BELOW_STORE_PRICE_CODE,
          message: BELOW_STORE_PRICE_MESSAGE,
        })
      } catch {
        // Fail closed: the cart is still checked again at checkout start.
        res.status(500)
        return original({ code: "unexpected", message: "Unexpected error" })
      }
    })()
    return res
  }) as typeof res.json
  next()
}
