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

/** 404 for a completed cart on every /store/carts/:id route (guest PII). */
export async function hideCompletedCart(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const id = req.params.id
  if (!id) {
    next()
    return
  }
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data } = await query.graph({
    entity: "cart",
    fields: ["id", "completed_at"],
    filters: { id },
  })
  if (data[0]?.completed_at) {
    res.status(404).json(NOT_FOUND)
    return
  }
  next()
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
