import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  checkLimit,
  clientIpKey,
  createLimiter,
  envInt,
  peekLimit,
  rateLimit,
  sendRateLimited,
  windowSeconds,
} from "../../lib/rate-limit"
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

const authIpLimit = () => envInt("AUTH_IP_RATE_LIMIT", 30)

/** Login, register and password reset attempts per client IP. */
export const authIpRateLimit = rateLimit({
  name: "auth_ip",
  limit: authIpLimit,
  failMode: "closed",
  // POST /auth/token/refresh shares the matcher; a refresh is not a guess.
  key: (req) => (req.params?.actor_type === "token" ? null : clientIpKey(req)),
})

/**
 * The same `auth_ip` counter as `authIpRateLimit` (counters are keyed by
 * limiter name), for password checks outside /auth/* such as the admin
 * step-up (IR-W2-221 H1): one budget per IP for login and step-up together.
 */
export const authIpLimiter = createLimiter(() => ({
  name: "auth_ip",
  limit: authIpLimit(),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))

/** Key of the login failure counters: `<actor_type>:<email, lower-cased>`. */
export function loginIdentifier(actor: string, raw: string): string {
  return `${actor}:${raw.trim().toLowerCase()}`
}

function authIdentifier(req: MedusaRequest): string | null {
  const body = (req.body ?? {}) as Record<string, unknown>
  const raw = body.email ?? body.identifier
  if (typeof raw !== "string" || !raw.trim()) return null
  return loginIdentifier(String(req.params?.actor_type ?? ""), raw)
}

/** Failed attempts per account identifier from one client IP. */
export const authFailIdentifierIpLimiter = createLimiter(() => ({
  name: "auth_fail_identifier_ip",
  limit: envInt("AUTH_IDENTIFIER_IP_RATE_LIMIT", 10),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))

/** Failed attempts per account identifier from all IPs together. */
export const authFailIdentifierLimiter = createLimiter(() => ({
  name: "auth_fail_identifier",
  limit: envInt("AUTH_IDENTIFIER_RATE_LIMIT", 50),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))

/**
 * Password guessing per account (IR-W2-72): only failed attempts count
 * (any 4xx answer but our own 429), so a correct login never uses up the
 * limit. A client already over a limit gets 429 before the password is
 * checked. Two counters: per identifier and IP (tight), so one attacker
 * cannot lock the owner out from the owner's own address; and per
 * identifier alone (loose), against guessing spread over many IPs. The
 * identifier is hashed by the limiter, never stored or logged.
 */
export async function authFailureLimit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const id = authIdentifier(req)
  if (!id) {
    next()
    return
  }
  let logger: { warn(m: string): void } | undefined
  try {
    logger = req.scope?.resolve(ContainerRegistrationKeys.LOGGER) as never
  } catch {
    logger = undefined
  }
  const pairs = [
    [authFailIdentifierIpLimiter, `${id}|${clientIpKey(req)}`],
    [authFailIdentifierLimiter, id],
  ] as const
  for (const [limiter, key] of pairs) {
    const d = await peekLimit(limiter, key, logger)
    if (!d.allowed) {
      sendRateLimited(res, d.retryAfterSeconds)
      return
    }
  }
  res.on("finish", () => {
    if (res.statusCode < 400 || res.statusCode >= 500 || res.statusCode === 429)
      return
    for (const [limiter, key] of pairs)
      void checkLimit(limiter, key, logger).catch(() => undefined)
  })
  next()
}
