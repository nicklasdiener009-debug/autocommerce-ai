import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { clientIpKey, envInt, rateLimit } from "../../lib/rate-limit"
import { MAX_LINE_QUANTITY } from "../store/ac/validation"

/**
 * Abuse limits for the public routes that Medusa serves itself (AG-015-38):
 * store list pagination, cart writes, promotion codes and the auth routes.
 * Every limiter is shared through Redis, keyed like the rest of
 * middlewares.ts (client IP as `clientIpKey`, IPv6 by /64) and fails closed.
 */

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

/** Largest `limit` a store list route accepts (the storefront asks for 50). */
export const STORE_MAX_PAGE_LIMIT = 100
/** Largest `offset`: deeper pages are a scrape, not a customer. */
export const STORE_MAX_OFFSET = 10_000

/** Distinct lines in one cart (env STORE_MAX_CART_LINES, default 25). */
export const maxCartLines = () => envInt("STORE_MAX_CART_LINES", 25)

function badRequest(res: MedusaResponse, code: string, message: string) {
  res.status(400).json({ code, message })
}

function intParam(v: unknown): number | null | undefined {
  if (v === undefined) return undefined
  if (typeof v !== "string" || !/^\d{1,9}$/.test(v)) return null
  return Number(v)
}

/**
 * Medusa's store list validators take any `limit` and `offset`, so one call
 * could ask for the whole catalogue with prices per region. Refuses a
 * non-numeric, repeated or too large value before Medusa reads it.
 */
export function capStorePagination(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const q = (req.query ?? {}) as Record<string, unknown>
  const limit = intParam(q.limit)
  const offset = intParam(q.offset)
  if (limit === null || (limit !== undefined && limit > STORE_MAX_PAGE_LIMIT)) {
    badRequest(
      res,
      "invalid_pagination",
      `limit must be a whole number from 0 to ${STORE_MAX_PAGE_LIMIT}`
    )
    return
  }
  if (offset === null || (offset !== undefined && offset > STORE_MAX_OFFSET)) {
    badRequest(
      res,
      "invalid_pagination",
      `offset must be a whole number from 0 to ${STORE_MAX_OFFSET}`
    )
    return
  }
  next()
}

/** New carts per client IP and window: a shopper needs one. */
export const storeCartCreateRateLimit = rateLimit({
  name: "store_cart_create_ip",
  limit: () => envInt("STORE_CART_CREATE_RATE_LIMIT", 30),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

/** Cart writes (lines, address, shipping, promotions) per client IP. */
export const storeCartWriteRateLimit = rateLimit({
  name: "store_cart_write_ip",
  limit: () => envInt("STORE_CART_WRITE_RATE_LIMIT", 300),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

/** Promotion code attempts per client IP: codes must not be guessable. */
export const storePromotionRateLimit = rateLimit({
  name: "store_cart_promotion_ip",
  limit: () => envInt("STORE_PROMOTION_RATE_LIMIT", 10),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

/**
 * `POST /store/carts` accepts `items`, which skipped the 1-10 quantity rule
 * of the line-item routes and had no count limit. Same rules here.
 */
export function validateCartCreateItems(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const items = (req.body as Record<string, unknown> | undefined)?.items
  if (items === undefined) {
    next()
    return
  }
  if (!Array.isArray(items) || items.length > maxCartLines()) {
    badRequest(
      res,
      "too_many_lines",
      `A cart holds at most ${maxCartLines()} lines`
    )
    return
  }
  for (const item of items) {
    const q = (item as Record<string, unknown> | null)?.quantity
    if (
      typeof q !== "number" ||
      !Number.isInteger(q) ||
      q < 1 ||
      q > MAX_LINE_QUANTITY
    ) {
      badRequest(
        res,
        "invalid_quantity",
        `Quantity must be a whole number from 1 to ${MAX_LINE_QUANTITY}`
      )
      return
    }
  }
  next()
}

/**
 * A new line only while the cart has fewer than `maxCartLines()` lines; more
 * of a variant already in the cart is always allowed. Each line costs a
 * price, stock and channel check at checkout start.
 */
export async function capCartLines(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const id = req.params.id
  const variantId = (req.body as Record<string, unknown> | undefined)
    ?.variant_id
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data } = await query.graph({
    entity: "cart",
    fields: ["id", "items.variant_id"],
    filters: { id },
  })
  const items: { variant_id?: string | null }[] = data[0]?.items ?? []
  if (
    items.length >= maxCartLines() &&
    !items.some((i) => i?.variant_id && i.variant_id === variantId)
  ) {
    badRequest(
      res,
      "too_many_lines",
      `A cart holds at most ${maxCartLines()} lines`
    )
    return
  }
  next()
}

/** Login, register and password reset attempts per client IP. */
export const authIpRateLimit = rateLimit({
  name: "auth_ip",
  limit: () => envInt("AUTH_IP_RATE_LIMIT", 30),
  failMode: "closed",
  // POST /auth/token/refresh shares the matcher; a refresh is not a guess.
  key: (req) => (req.params?.actor_type === "token" ? null : clientIpKey(req)),
})

/**
 * The same per account identifier (`email` for emailpass, `identifier` for a
 * reset), so a password guess spread over many IPs is still counted. The
 * limiter hashes the identifier; it is never stored or logged.
 */
export const authIdentifierRateLimit = rateLimit({
  name: "auth_identifier",
  limit: () => envInt("AUTH_IDENTIFIER_RATE_LIMIT", 10),
  failMode: "closed",
  key: (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const raw = body.email ?? body.identifier
    if (typeof raw !== "string" || !raw.trim()) return null
    const actor = String(req.params?.actor_type ?? "")
    return `${actor}:${raw.trim().toLowerCase()}`
  },
})
