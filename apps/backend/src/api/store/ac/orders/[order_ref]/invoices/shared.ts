import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../../../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../../../modules/order-access/service"
import { statusFailIpLimiter, statusFailRefLimiter } from "../../../rate-limits"
import {
  checkLimit,
  clientIpKey,
  sendRateLimited,
} from "../../../../../../lib/rate-limit"

/**
 * Same access rule as the order status route: x-ac-order-token, and an
 * unknown ref, missing token or wrong token all give the same 404, counted by
 * the same failure limiters. Returns the Medusa order id, or undefined after
 * answering.
 */
export async function orderIdForRequest(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<string | undefined> {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const cartId = await orderAccess.resolveAccess(
    req.params.order_ref,
    req.get("x-ac-order-token")
  )
  if (!cartId) {
    const decisions = await Promise.all([
      checkLimit(statusFailIpLimiter, clientIpKey(req), logger),
      checkLimit(
        statusFailRefLimiter,
        String(req.params.order_ref ?? ""),
        logger
      ),
    ])
    const refused = decisions.filter(
      (d): d is Extract<typeof d, { allowed: false }> => !d.allowed
    )
    if (refused.length) {
      sendRateLimited(res, Math.max(...refused.map((d) => d.retryAfterSeconds)))
      return undefined
    }
    res.status(404).json({ code: "not_found", message: "Order not found" })
    return undefined
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
  const { data } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cartId },
  })
  const orderId = data[0]?.order_id
  if (!orderId) {
    res.status(404).json({ code: "not_found", message: "Order not found" })
    return undefined
  }
  return orderId
}
