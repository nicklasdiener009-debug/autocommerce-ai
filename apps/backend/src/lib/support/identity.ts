/**
 * Identity rule (commerce-operations.md 5.2, frozen v1.1). Order facts are
 * given only for an order whose guest order reference and access token check
 * out through `order_access.resolveAccess` (hashed token, constant-time
 * compare; never re-implemented here). An order number, an e-mail address or
 * a claim in the text never verifies anything.
 *
 * Runs in the app container (a route or workflow step): the result, a
 * verified order id or a failure, is passed into the support module.
 */

import { emailHash } from "./sender"

export type IdentityDeps = {
  /** `order_access.resolveAccess`: the cart id, or null (no oracle). */
  resolveAccess(order_ref: unknown, token: unknown): Promise<string | null>
  /** The order completed from a cart and its sales channel, or null. */
  orderForCart(cart_id: string): Promise<{
    order_id: string
    sales_channel_id: string | null
    /** The order's e-mail, for the sender check (5.4); absent = unknown. */
    email?: string | null
  } | null>
}

export type IdentityResult =
  | { verified: true; order_id: string; order_email_hash: string | null }
  | { verified: false; reason: "no_access" | "no_order" | "other_store" }

/**
 * Verifies an order reference and token for a case of `store_id`. Until
 * `store_profile` is on main the order's `sales_channel_id` stands in for the
 * store (contract 2.3), so an order of another store never verifies.
 */
export async function verifyOrderAccess(
  deps: IdentityDeps,
  input: { order_ref: unknown; token: unknown },
  store_id: string
): Promise<IdentityResult> {
  const cart = await deps.resolveAccess(input.order_ref, input.token)
  if (!cart) return { verified: false, reason: "no_access" }
  const order = await deps.orderForCart(cart)
  if (!order) return { verified: false, reason: "no_order" }
  if (order.sales_channel_id !== store_id)
    return { verified: false, reason: "other_store" }
  return {
    verified: true,
    order_id: order.order_id,
    order_email_hash: emailHash(order.email),
  }
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

/** Cart to order through Medusa, as the guarded order status route does. */
export function medusaOrderForCart(query: Query): IdentityDeps["orderForCart"] {
  return async (cart_id) => {
    const { data: links } = await query.graph({
      entity: "order_cart",
      fields: ["order_id"],
      filters: { cart_id },
    })
    const order_id = links[0]?.order_id
    if (typeof order_id !== "string") return null
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "sales_channel_id", "email"],
      filters: { id: order_id },
    })
    if (!data[0]) return null
    return {
      order_id: data[0].id,
      sales_channel_id: data[0].sales_channel_id ?? null,
      email: data[0].email ?? null,
    }
  }
}
