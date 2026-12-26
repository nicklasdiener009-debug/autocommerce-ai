import type { MedusaRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../../../modules/order-access"
import type OrderAccessModuleService from "../../../modules/order-access/service"
import { keyAllowsChannel } from "../../guards/store-hardening"

/** Masks an email as a***@example.com (first-shopping-journey.md section 7). */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !email.includes("@")) {
    return null
  }
  const at = email.lastIndexOf("@")
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`
}

/**
 * The cart id behind `:order_ref` and `x-ac-order-token` (or the signed link
 * token), only when the cart belongs to a store of the request's publishable
 * key (B184-01): store B's storefront never shows store A's order, even to
 * someone who holds A's token. Null otherwise, so the routes answer it like
 * an unknown ref (same 404, same failure limits).
 */
export async function resolveStoreOrderAccess(
  req: MedusaRequest
): Promise<string | null> {
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const cartId = await orderAccess.resolveAccess(
    req.params.order_ref,
    req.get("x-ac-order-token")
  )
  if (!cartId) return null
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
  const { data } = await query.graph({
    entity: "cart",
    fields: ["id", "sales_channel_id"],
    filters: { id: cartId },
  })
  return keyAllowsChannel(req, data[0]?.sales_channel_id) ? cartId : null
}
