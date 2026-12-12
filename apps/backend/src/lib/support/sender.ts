import { createHmac } from "node:crypto"

/**
 * Sender check (contract 5.4 amendment, AG-010-04). A case keeps only a
 * keyed hash of the sender's e-mail address, never the address: HMAC-SHA256
 * with the server secret PII_HASH_SECRET (IR-W2-27 M1), so a list of known
 * addresses cannot be hashed and compared without the secret. When an order
 * verifies, the order's e-mail is hashed the same way and compared; a
 * mismatch escalates `identity_uncertain`.
 */

export const PII_HASH_SECRET_ENV = "PII_HASH_SECRET"
/** The value .env.example ships with; never accepted in production. */
export const PII_HASH_PLACEHOLDER = "replace-with-local-random-value"
export const MIN_PII_HASH_SECRET_CHARS = 16
/** Used outside production when the variable is unset (local, tests). */
const DEVELOPMENT_SECRET = "ac-development-only-pii-hash-key"

type Env = Record<string, string | undefined>

const isProduction = (env: Env) =>
  env.NODE_ENV === "production" || env.AC_ENVIRONMENT === "production"

export class PiiHashSecretError extends Error {
  constructor() {
    super(
      `${PII_HASH_SECRET_ENV} must be set to a private value of at least ${MIN_PII_HASH_SECRET_CHARS} characters in production`
    )
    this.name = "PiiHashSecretError"
  }
}

/** Startup check (medusa-config.ts): production refuses a weak or missing key. */
export function assertPiiHashSecret(env: Env = process.env): void {
  if (!isProduction(env)) return
  const v = env[PII_HASH_SECRET_ENV]?.trim() ?? ""
  if (v.length < MIN_PII_HASH_SECRET_CHARS || v === PII_HASH_PLACEHOLDER)
    throw new PiiHashSecretError()
}

/** The key for personal-data hashes; throws in production without one. */
export function piiHashSecret(env: Env = process.env): string {
  assertPiiHashSecret(env)
  const v = env[PII_HASH_SECRET_ENV]?.trim()
  return v ? v : DEVELOPMENT_SECRET
}

/** Keyed hash of a trimmed, lower-cased e-mail address; null if none. */
export function emailHash(
  email: unknown,
  secret: string = piiHashSecret()
): string | null {
  if (typeof email !== "string") return null
  const e = email.trim().toLowerCase()
  if (!e || !e.includes("@")) return null
  return createHmac("sha256", secret).update(e).digest("hex")
}

/** null when either side is unknown; otherwise whether the hashes match. */
export function senderMatchesOrder(
  sender_email_hash: string | null,
  order_email_hash: string | null
): boolean | null {
  if (!sender_email_hash || !order_email_hash) return null
  return sender_email_hash === order_email_hash
}
