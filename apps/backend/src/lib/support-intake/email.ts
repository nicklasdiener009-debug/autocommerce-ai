import { createHmac } from "node:crypto"
import { canonicaliseEmail } from "../email/canonical"
import { acEnvironment } from "../ops/governance-port"

/**
 * Reply addresses of the storefront contact form (AG-010-02). The address is
 * normalised (canonicalised: trim, lowercase, NFKC, invisible characters stripped) and hashed with HMAC-SHA256 under
 * SUPPORT_EMAIL_HASH_KEY, so rate limits and privacy-request matching never
 * need the address itself, and the hash cannot be reversed with a public
 * address list. Outside development and test the key is required.
 */

export const DEV_HASH_KEY = "dev-only-support-email-hash-key"
const MIN_KEY_LENGTH = 16

export class EmailHashKeyMissing extends Error {
  constructor() {
    super("SUPPORT_EMAIL_HASH_KEY is not configured")
    this.name = "EmailHashKeyMissing"
  }
}

export class EmailNotCanonical extends Error {
  constructor() {
    super("email cannot be canonicalised")
    this.name = "EmailNotCanonical"
  }
}

/** Canonical address; fails closed (throws) rather than hash a weaker form. */
export function normaliseEmail(email: string): string {
  const c = canonicaliseEmail(email)
  if (c === null) throw new EmailNotCanonical()
  return c
}

/** The HMAC key; throws outside development/test when it is unset or short. */
export function emailHashKey(
  env: Record<string, string | undefined> = process.env
): string {
  const key = env.SUPPORT_EMAIL_HASH_KEY
  if (typeof key === "string" && key.length >= MIN_KEY_LENGTH) return key
  const mode = acEnvironment(env)
  if (
    (mode === "development" || mode === "test") &&
    env.NODE_ENV !== "production"
  )
    return DEV_HASH_KEY
  throw new EmailHashKeyMissing()
}

/** Lowercase hex HMAC-SHA256 of the normalised address. */
export function emailHash(
  email: string,
  env: Record<string, string | undefined> = process.env
): string {
  return createHmac("sha256", emailHashKey(env))
    .update(normaliseEmail(email))
    .digest("hex")
}
