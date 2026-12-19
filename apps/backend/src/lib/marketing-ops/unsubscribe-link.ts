import { createHmac, timingSafeEqual } from "node:crypto"
import { consentHashKey } from "./consent"

/**
 * One-click unsubscribe token (RFC 8058). HMAC-SHA256 over store and subject
 * key with the consent hash key, so nothing is stored and no login is needed.
 * No usable key means no token and no verification (fail closed).
 */

function mac(key: string, store_id: string, subject_key: string): string {
  return createHmac("sha256", key)
    .update(`ac-unsub:v1:${store_id}:${subject_key}`, "utf8")
    .digest("base64url")
}

export function signUnsubscribeToken(
  store_id: string,
  subject_key: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  const key = consentHashKey(env)
  return key ? mac(key, store_id, subject_key) : null
}

export function verifyUnsubscribeToken(
  store_id: string,
  subject_key: string,
  token: unknown,
  env: Record<string, string | undefined> = process.env
): boolean {
  const key = consentHashKey(env)
  if (!key || typeof token !== "string" || token.length !== 43) return false
  const a = Buffer.from(mac(key, store_id, subject_key))
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}
