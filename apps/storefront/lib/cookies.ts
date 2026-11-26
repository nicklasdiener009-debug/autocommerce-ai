// Cookie names and options (contract sections 4, 5 and 8).
// Only IDs and opaque tokens are stored; never prices or totals.

export const CART_COOKIE = "ac_cart"
export const LOCALE_COOKIE = "ac_locale"
const ORDER_COOKIE_PREFIX = "ac_order_"

const CART_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** Medusa cart IDs look like `cart_01H...`. Anything else is rejected. */
export function isValidCartId(value: unknown): value is string {
  return typeof value === "string" && CART_ID_PATTERN.test(value)
}

const ORDER_REF_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

/** Opaque order reference from the start route (16 random bytes, base64url). */
export function isValidOrderRef(value: unknown): value is string {
  return typeof value === "string" && ORDER_REF_PATTERN.test(value)
}

export function orderCookieName(orderRef: string): string {
  if (!isValidOrderRef(orderRef)) throw new Error("invalid order reference")
  return `${ORDER_COOKIE_PREFIX}${orderRef}`
}

const THIRTY_DAYS = 60 * 60 * 24 * 30

export function baseCookieOptions(
  production = process.env.NODE_ENV === "production"
) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: production,
    path: "/",
  }
}

export function cartCookieOptions() {
  return { ...baseCookieOptions(), maxAge: THIRTY_DAYS }
}

export function orderCookieOptions() {
  return { ...baseCookieOptions(), maxAge: THIRTY_DAYS }
}

export function localeCookieOptions() {
  return { ...baseCookieOptions(), maxAge: 60 * 60 * 24 * 365 }
}

/** Index of order refs with a token cookie, oldest first (S-03). */
export const ORDER_INDEX_COOKIE = "ac_orders"
export const MAX_ORDER_COOKIES = 5

/**
 * Add `ref` as the newest entry of the order index and return which refs
 * fall out, so their `ac_order_<ref>` cookies can be deleted.
 */
export function rememberOrderRef(
  index: string | undefined,
  ref: string,
  max = MAX_ORDER_COOKIES
): { index: string; evict: string[] } {
  const refs = (index ?? "")
    .split(".")
    .filter((entry) => isValidOrderRef(entry) && entry !== ref)
  refs.push(ref)
  const evict = refs.slice(0, Math.max(0, refs.length - max))
  return { index: refs.slice(evict.length).join("."), evict }
}
