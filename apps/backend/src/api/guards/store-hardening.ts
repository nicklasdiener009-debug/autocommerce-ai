import type {
  AuthenticatedMedusaRequest,
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { MAX_LINE_QUANTITY } from "../store/ac/validation"

/**
 * Store-API hardening (first-shopping-journey.md sections 4, 7 and 9).
 */

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

const NOT_FOUND = { type: "not_found", message: "Not found" }

function containsKey(value: unknown, key: string, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== "object") {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((v) => containsKey(v, key, depth + 1))
  }
  return Object.entries(value as Record<string, unknown>).some(
    ([k, v]) => k === key || containsKey(v, key, depth + 1)
  )
}

/**
 * `metadata` is rejected anywhere in a store cart or line-item body: store
 * clients can read cart metadata, and the backend must never trust it.
 */
export function rejectMetadata(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (containsKey(req.body, "metadata")) {
    res.status(400).json({
      code: "metadata_not_allowed",
      message: "metadata is not accepted",
    })
    return
  }
  next()
}

/** Line quantity 1 to 10 (section 4). */
export function validateLineQuantity(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const q = (req.body as Record<string, unknown> | undefined)?.quantity
  if (
    typeof q !== "number" ||
    !Number.isInteger(q) ||
    q < 1 ||
    q > MAX_LINE_QUANTITY
  ) {
    res.status(400).json({
      code: "invalid_quantity",
      message: `Quantity must be a whole number from 1 to ${MAX_LINE_QUANTITY}`,
    })
    return
  }
  next()
}

/**
 * True when the request's publishable key may act on `channel`: the key names
 * that sales channel (B184-01). A key without channels, a missing context or
 * a cart without a channel never matches (fail closed).
 */
export function keyAllowsChannel(req: unknown, channel: unknown): boolean {
  const ids = (
    req as { publishable_key_context?: { sales_channel_ids?: unknown } }
  )?.publishable_key_context?.sales_channel_ids
  return (
    typeof channel === "string" &&
    !!channel &&
    Array.isArray(ids) &&
    ids.includes(channel)
  )
}

/**
 * 404 unless the cart `id` may be shown to this request: a completed cart is
 * gone for store clients (guest PII), and a cart of another store is never
 * read or changed with this store's key, even by someone who holds its id
 * (B184-01). Unknown ids go on to Medusa's own 404.
 */
async function cartGuard(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
  id: unknown
) {
  try {
    if (typeof id !== "string" || !id) {
      next()
      return
    }
    const query = req.scope.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as Query
    const { data } = await query.graph({
      entity: "cart",
      fields: ["id", "completed_at", "sales_channel_id"],
      filters: { id },
    })
    const cart = data[0]
    if (
      cart &&
      (cart.completed_at || !keyAllowsChannel(req, cart.sales_channel_id))
    ) {
      res.status(404).json(NOT_FOUND)
      return
    }
    next()
  } catch (e) {
    next(e)
  }
}

/**
 * Every /store/carts/:id route: 404 for a completed cart and for a cart of
 * another store than the publishable key's.
 */
export async function hideCompletedCart(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  await cartGuard(req, res, next, req.params.id)
}

/**
 * Store routes that name a cart outside the path: `GET /store/shipping-options`
 * (`cart_id` query) and `POST /store/shipping-options/:id/calculate` (`cart_id`
 * body). Same rule as `hideCompletedCart` (B184-01).
 */
export async function hideForeignCartRef(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const fromQuery = (req.query as Record<string, unknown> | undefined)?.cart_id
  const fromBody = (req.body as Record<string, unknown> | undefined)?.cart_id
  await cartGuard(req, res, next, fromQuery ?? fromBody)
}

/**
 * Store clients may not create payment collections or sessions; only the
 * checkout start route does, server-side. The same guard blocks
 * `POST /store/carts/:id/complete`: only the verified Stripe webhook completes
 * a cart (code review AG6-02; with an async method Medusa would otherwise
 * complete it into an unpaid order).
 */
export function blockStorePaymentCreation(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
) {
  res.status(404).json(NOT_FOUND)
}

/**
 * Medusa 2.23.0's `GET /store/orders/:id` has no authentication. After
 * `authenticate("customer", ...)` this also requires that the order belongs to
 * the signed-in customer. Guests (D-016) never pass; they use the token route.
 */
export async function requireOwnOrder(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const customerId = (req as AuthenticatedMedusaRequest).auth_context?.actor_id
  const orderId = req.params.id
  if (!customerId || !orderId) {
    res.status(404).json(NOT_FOUND)
    return
  }
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "customer_id"],
    filters: { id: orderId },
  })
  if (!data[0] || data[0].customer_id !== customerId) {
    res.status(404).json(NOT_FOUND)
    return
  }
  next()
}
