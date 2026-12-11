import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Store return URL for the Checkout Session (product-lifecycle.md section 7.2,
 * AG-007-05). The payment provider cannot read the store module, so the
 * checkout start route resolves the cart's `store_profile.storefront_url` and
 * passes it in the payment session data with a server-side HMAC. The provider
 * uses a passed URL only when that HMAC matches, so no request field can
 * choose where a customer returns to.
 */

/** Payment session data fields; both or neither. */
export type ReturnBaseData = { return_base: string; return_sig: string }

const URL_MAX = 2048

/**
 * The parsed URL's origin and path without trailing slashes, or null unless it
 * is https (or http on localhost) with no credentials, query or fragment (the
 * provider appends its own path and query). Whitespace, control characters
 * and backslashes are refused, because the URL parser would silently rewrite
 * them and Stripe would get another URL than the one checked.
 */
export function normalizeReturnBase(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > URL_MAX ||
    /[\s\\\u0000-\u001f\u007f]/.test(value)
  ) {
    return null
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const localHttp =
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  if (url.protocol !== "https:" && !localHttp) {
    return null
  }
  if (url.username || url.password || url.search || url.hash) {
    return null
  }
  if (value.includes("?") || value.includes("#")) {
    return null
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`
}

function mac(secret: string, cartId: string, base: string): string {
  return createHmac("sha256", secret)
    .update(`ac-return-base:v1\n${cartId}\n${base}`)
    .digest("hex")
}

/** Signs a normalised base for one cart. `secret` is the Stripe test key. */
export function signReturnBase(
  secret: string,
  cartId: string,
  base: string
): ReturnBaseData {
  return { return_base: base, return_sig: mac(secret, cartId, base) }
}

/** True only for a base this backend signed for this cart. */
export function verifyReturnBase(
  secret: string | undefined,
  cartId: unknown,
  base: unknown,
  sig: unknown
): boolean {
  if (
    !secret ||
    typeof cartId !== "string" ||
    typeof base !== "string" ||
    typeof sig !== "string" ||
    !/^[0-9a-f]{64}$/.test(sig) ||
    normalizeReturnBase(base) !== base
  ) {
    return false
  }
  const expected = Buffer.from(mac(secret, cartId, base), "hex")
  const given = Buffer.from(sig, "hex")
  return timingSafeEqual(given, expected)
}
