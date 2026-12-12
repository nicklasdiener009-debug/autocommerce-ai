import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Signed order-status link (AG-016-05). The order e-mails carry
 * `https://<storefront>/<lang>/order/<ref>/link?k=<token>`; the token is
 * `l1.<expiry seconds>.<HMAC-SHA256 of ref and expiry>`, so nothing about the
 * link is stored and a restart or a new e-mail never invalidates an older one
 * before its expiry. It proves access to one order_ref only (read status, and
 * the customer's own requests, which still need the checkout e-mail).
 * No `ORDER_LINK_SECRET` (at least 32 characters) means no link is built and
 * none verifies (fail closed).
 */

export const LINK_PREFIX = "l1."
export const LINK_TTL_SECONDS = 90 * 24 * 3600
const MAX_TOKEN = 128

function secret(env: NodeJS.ProcessEnv): string | null {
  const s = env.ORDER_LINK_SECRET
  return typeof s === "string" && s.length >= 32 ? s : null
}

function mac(key: string, ref: string, exp: number): string {
  return createHmac("sha256", key)
    .update(`ac-order-link:v1:${ref}:${exp}`, "utf8")
    .digest("base64url")
}

export function signOrderLink(
  ref: string,
  nowSeconds: number,
  env: NodeJS.ProcessEnv = process.env,
  ttlSeconds = LINK_TTL_SECONDS
): string | null {
  const key = secret(env)
  if (!key || !/^[A-Za-z0-9_-]{22}$/.test(ref)) return null
  const exp = Math.floor(nowSeconds) + ttlSeconds
  return `${LINK_PREFIX}${exp}.${mac(key, ref, exp)}`
}

export function isLinkToken(token: unknown): token is string {
  return (
    typeof token === "string" &&
    token.startsWith(LINK_PREFIX) &&
    token.length <= MAX_TOKEN
  )
}

export function verifyOrderLink(
  ref: string,
  token: unknown,
  nowSeconds: number,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const key = secret(env)
  if (!key || !isLinkToken(token)) return false
  const m = /^l1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token)
  if (!m) return false
  const exp = Number(m[1])
  const a = Buffer.from(mac(key, ref, exp))
  const b = Buffer.from(m[2])
  return a.length === b.length && timingSafeEqual(a, b) && exp > nowSeconds
}

/** Link target in the storefront; https origin only. */
export function orderStatusUrl(
  origin: string,
  locale: string,
  ref: string,
  token: string
): string {
  const u = new URL(`/${locale.slice(0, 2)}/order/${ref}/link`, origin)
  u.searchParams.set("k", token)
  return u.toString()
}
