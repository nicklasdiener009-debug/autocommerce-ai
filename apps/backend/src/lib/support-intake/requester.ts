/**
 * Order-token check for support intake and privacy requests (AG-010-02,
 * review IR-W2-01 HIGH-1). Like `verifyOrderAccess` (contract 5.2) it goes
 * only through `order_access.resolveAccess` and refuses an order of another
 * store, and it also returns the HMAC of the order's e-mail address. A
 * privacy request verifies only when that hash equals the hash of the
 * request's contact address (checked again inside the privacy module), so
 * holding some order token of the store is not enough to act on someone
 * else's address. Runs in the app container.
 */

export type RequesterDeps = {
  /** `order_access.resolveAccess`: the cart id, or null (no oracle). */
  resolveAccess(order_ref: unknown, token: unknown): Promise<string | null>
  /** The order completed from a cart, its sales channel and e-mail, or null. */
  orderForCart(cart_id: string): Promise<{
    order_id: string
    sales_channel_id: string | null
    email: string | null
  } | null>
}

export type TokenCheck =
  | { verified: true; order_id: string; email_hash: string | null }
  | { verified: false }

export async function checkOrderToken(
  deps: RequesterDeps,
  input: { order_ref: unknown; token: unknown },
  store_id: string,
  hashEmail: (email: string) => string
): Promise<TokenCheck> {
  const cart = await deps.resolveAccess(input.order_ref, input.token)
  if (!cart) return { verified: false }
  const order = await deps.orderForCart(cart)
  if (!order || order.sales_channel_id !== store_id) return { verified: false }
  const email =
    typeof order.email === "string" && order.email.trim() ? order.email : null
  return {
    verified: true,
    order_id: order.order_id,
    email_hash: email ? safeHash(hashEmail, email) : null,
  }
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

/** Cart to order (id, sales channel, e-mail) through Medusa's order_cart link. */
export function medusaOrderWithEmail(
  query: Query
): RequesterDeps["orderForCart"] {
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
      email: typeof data[0].email === "string" ? data[0].email : null,
    }
  }
}

/** An order address that cannot be canonicalised matches nothing (fail closed). */
function safeHash(
  hashEmail: (e: string) => string,
  email: string
): string | null {
  try {
    return hashEmail(email)
  } catch (e) {
    if (e instanceof Error && e.name === "EmailNotCanonical") return null
    throw e
  }
}
