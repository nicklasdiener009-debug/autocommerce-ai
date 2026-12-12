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

/**
 * Keys for the return URL HMAC (AG-007-17). A dedicated secret,
 * CHECKOUT_RETURN_SECRET, decouples the signature from the Stripe key, so a
 * Stripe key rotation no longer breaks open store sessions. Rotating the
 * signing secret itself: move the old value to CHECKOUT_RETURN_SECRET_PREVIOUS
 * for a grace window (at least the payment session lifetime), then remove it.
 * Without a dedicated secret the Stripe test key still signs (local dev and
 * existing installs); to migrate, set the new secret and put the old Stripe
 * key in CHECKOUT_RETURN_SECRET_PREVIOUS for the grace window.
 */
export type ReturnSigningKeys = {
  /** Signs new bases; undefined when nothing is configured. */
  sign?: string
  /** Accepted for verification, current first. */
  verify: string[]
}

export const RETURN_SECRET_MIN_LENGTH = 32

export class ReturnSecretConfigError extends Error {
  constructor(name: string) {
    super(
      `${name} must be at least ${RETURN_SECRET_MIN_LENGTH} characters; refusing to start.`
    )
    this.name = "ReturnSecretConfigError"
  }
}

/** Throws at config time for a dedicated secret that is set but too short. */
export function assertReturnSecret(
  value: string | undefined,
  name: string
): void {
  if (value !== undefined && value.length < RETURN_SECRET_MIN_LENGTH) {
    throw new ReturnSecretConfigError(name)
  }
}

export function returnSigningKeys(options: {
  apiKey?: string
  returnSecret?: string
  returnSecretPrevious?: string
}): ReturnSigningKeys {
  const sign = options.returnSecret || options.apiKey || undefined
  if (!sign) {
    // Nothing can be re-signed, so nothing is accepted either.
    return { sign: undefined, verify: [] }
  }
  const verify = [sign, options.returnSecretPrevious].filter(
    (k, i, all): k is string => !!k && all.indexOf(k) === i
  )
  return { sign, verify }
}

/** Signs a normalised base for one cart with the current signing key. */
export function signReturnBase(
  secret: string,
  cartId: string,
  base: string
): ReturnBaseData {
  return { return_base: base, return_sig: mac(secret, cartId, base) }
}

/**
 * True only for a base this backend signed for this cart with one of the
 * accepted keys (current or, during a rotation, previous).
 */
export function verifyReturnBase(
  secrets: string | readonly string[] | undefined,
  cartId: unknown,
  base: unknown,
  sig: unknown
): boolean {
  const keys = (
    typeof secrets === "string" ? [secrets] : (secrets ?? [])
  ).filter((k) => !!k)
  if (
    keys.length === 0 ||
    typeof cartId !== "string" ||
    typeof base !== "string" ||
    typeof sig !== "string" ||
    !/^[0-9a-f]{64}$/.test(sig) ||
    normalizeReturnBase(base) !== base
  ) {
    return false
  }
  const given = Buffer.from(sig, "hex")
  let ok = false
  // Every key is checked, so timing does not reveal which one matched.
  for (const key of keys) {
    const expected = Buffer.from(mac(key, cartId, base), "hex")
    ok = timingSafeEqual(given, expected) || ok
  }
  return ok
}
