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
 *
 * Rotation (B128-02): links are always signed with `ORDER_LINK_SECRET`. During
 * a rotation the old value goes into `ORDER_LINK_SECRET_PREVIOUS`, which only
 * verifies, so links already in customers' mailboxes keep working until they
 * expire (at most LINK_TTL_SECONDS). Remove it after that, or at once to kill
 * a leaked link. Both MACs are always computed and compared in constant time.
 */

export const LINK_PREFIX = "l1."
export const LINK_TTL_SECONDS = 90 * 24 * 3600
const MAX_TOKEN = 128

function usable(s: unknown): s is string {
  return typeof s === "string" && s.length >= 32
}

function secret(env: NodeJS.ProcessEnv): string | null {
  const s = env.ORDER_LINK_SECRET
  return usable(s) ? s : null
}

/** Verify-only secret of a rotation; ignored when equal to the current one. */
function previousSecret(
  env: NodeJS.ProcessEnv,
  current: string
): string | null {
  const s = env.ORDER_LINK_SECRET_PREVIOUS
  return usable(s) && s !== current ? s : null
}

function sameMac(expected: string, given: Buffer): boolean {
  const a = Buffer.from(expected)
  return a.length === given.length && timingSafeEqual(a, given)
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
  const given = Buffer.from(m[2])
  const current = sameMac(mac(key, ref, exp), given)
  const prev = previousSecret(env, key)
  // Same work with or without a previous secret configured for this token.
  const old = sameMac(mac(prev ?? key, ref, exp), given) && prev !== null
  // exp is also capped at now + LINK_TTL_SECONDS (IR-W2-121 L2): a leaked secret
  // cannot forge a link that lives longer than a legitimate one.
  return (current || old) && exp > nowSeconds && exp <= nowSeconds + LINK_TTL_SECONDS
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
