import { canonicaliseEmail } from "../email/canonical"
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { acEnvironment } from "../ops/governance-port"
import {
  CONSENT_SOURCES,
  NOT_CONSENT_SOURCES,
  type ConsentSource,
  type ConsentStatus,
} from "./types"

/**
 * Marketing consent rules (contract 8.3; brief deliverable 3).
 *
 * - Marketing consent is separate from transactional notices: this package
 *   never decides whether an order confirmation may be sent, and nothing a
 *   transactional flow records is consent.
 * - An order is never consent: `order`, `checkout` and similar sources are
 *   refused with `order_is_not_consent`.
 * - Double opt-in: a signup creates a `pending` record with the hash of a
 *   one-time token; only the matching token, before it expires, confirms it.
 * - Suppression and unsubscribe are checked before any send; a suppressed
 *   subject is never eligible, whatever its consent says.
 * - No personal data is stored: a subject is the store-scoped SHA-256 key of
 *   the normalised e-mail address (`subjectKey`), the address itself is never
 *   kept, logged or put into an event.
 */

export const DOUBLE_OPT_IN_TTL_MS = 48 * 3600 * 1000

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/

export class ConsentRuleError extends Error {
  constructor(
    readonly code:
      | "invalid_address"
      | "order_is_not_consent"
      | "invalid_source"
      | "invalid_token"
      | "token_expired"
      | "not_pending"
      | "hash_key_missing",
    message?: string
  ) {
    super(message ?? code)
    this.name = "ConsentRuleError"
  }
}

/** Canonical address (see lib/email/canonical); throws `invalid_address` without echoing it. */
export function normaliseAddress(address: string): string {
  const a = canonicaliseEmail(address) ?? ""
  if (a.length > 320 || !EMAIL.test(a)) {
    throw new ConsentRuleError("invalid_address", "address is not valid")
  }
  return a
}

/** Server secret for subject keys (SEC-W2-04); required outside development and test. */
export const CONSENT_HASH_KEY_ENV = "MARKETING_CONSENT_HASH_KEY"
/** Minimum length of a configured key. */
export const CONSENT_HASH_KEY_MIN_LENGTH = 32
/** Fixed key used only in development and test when none is configured. */
export const DEV_CONSENT_HASH_KEY = "marketing-consent-dev-and-test-only-key"

/**
 * The HMAC key for subject keys, or null when none may be used: a configured
 * key must be at least 32 characters; without one, only development and test
 * (AC_ENVIRONMENT, and NODE_ENV not production) fall back to a fixed key.
 */
export function consentHashKey(
  env: Record<string, string | undefined> = process.env
): string | null {
  const configured = env[CONSENT_HASH_KEY_ENV]
  if (configured !== undefined && configured !== "") {
    return configured.length >= CONSENT_HASH_KEY_MIN_LENGTH ? configured : null
  }
  const name = acEnvironment(env)
  if (
    (name === "development" || name === "test") &&
    env.NODE_ENV !== "production"
  ) {
    return DEV_CONSENT_HASH_KEY
  }
  return null
}

/**
 * Store-scoped pseudonymous subject key: HMAC-SHA256 under a server secret of
 * the store id and the normalised address. Without the secret a list of
 * addresses cannot be matched to keys, and the same address in two stores
 * gives two unrelated keys.
 */
export function subjectKey(
  store_id: string,
  address: string,
  hash_key: string
): string {
  if (!hash_key)
    throw new ConsentRuleError("hash_key_missing", "no subject hash key")
  const a = normaliseAddress(address)
  return `msub_${createHmac("sha256", hash_key).update(`${store_id}\n${a}`).digest("hex")}`
}

export const SUBJECT_KEY = /^msub_[0-9a-f]{64}$/

export function tokenHash(token: string): string {
  return createHash("sha256").update(`doi\n${token}`).digest("hex")
}

/** Refuses anything that is not an explicit consent source. */
export function checkConsentSource(source: string): ConsentSource {
  if ((NOT_CONSENT_SOURCES as readonly string[]).includes(source)) {
    throw new ConsentRuleError(
      "order_is_not_consent",
      "an order or a transactional step is never marketing consent"
    )
  }
  if (!(CONSENT_SOURCES as readonly string[]).includes(source)) {
    throw new ConsentRuleError("invalid_source", "unknown consent source")
  }
  return source as ConsentSource
}

export type ConsentRecord = {
  status: ConsentStatus
  source: ConsentSource
  token_hash: string | null
  recorded_at: Date
}

/** The newest record wins (records are append-only). */
export function currentConsent(
  records: readonly ConsentRecord[]
): ConsentRecord | null {
  let best: ConsentRecord | null = null
  for (const r of records) {
    if (!best || r.recorded_at.getTime() >= best.recorded_at.getTime()) {
      best = r
    }
  }
  return best
}

export type ConsentStep =
  | { kind: "request"; token_hash: string }
  | { kind: "confirm"; token: string }
  | { kind: "withdraw"; source: "unsubscribe_link" | "admin_withdrawal" }

export type NextConsent =
  | { write: false; status: ConsentStatus }
  | {
      write: true
      status: ConsentStatus
      source: ConsentSource
      token_hash: string | null
    }

/**
 * The record a step appends, or none when nothing changes.
 * - request: `pending` with a fresh token hash, unless already confirmed
 *   (a second signup never downgrades or re-opens a confirmed consent).
 * - confirm: only from `pending`, only with the matching unexpired token.
 * - withdraw: always allowed (stopping is always allowed), idempotent.
 */
export function nextConsent(
  current: ConsentRecord | null,
  step: ConsentStep,
  now: Date
): NextConsent {
  switch (step.kind) {
    case "request":
      if (current?.status === "confirmed") {
        return { write: false, status: "confirmed" }
      }
      return {
        write: true,
        status: "pending",
        source: "signup_form",
        token_hash: step.token_hash,
      }
    case "confirm": {
      if (current?.status !== "pending" || !current.token_hash) {
        throw new ConsentRuleError("not_pending", "no pending signup")
      }
      if (!hashesEqual(tokenHash(step.token), current.token_hash)) {
        throw new ConsentRuleError("invalid_token", "token does not match")
      }
      if (
        now.getTime() - current.recorded_at.getTime() >
        DOUBLE_OPT_IN_TTL_MS
      ) {
        throw new ConsentRuleError("token_expired", "token has expired")
      }
      return {
        write: true,
        status: "confirmed",
        source: "double_opt_in_confirmation",
        token_hash: null,
      }
    }
    case "withdraw":
      if (current?.status === "withdrawn") {
        return { write: false, status: "withdrawn" }
      }
      return {
        write: true,
        status: "withdrawn",
        source: step.source,
        token_hash: null,
      }
  }
}

export type SendBlock =
  "suppressed" | "no_consent" | "consent_pending" | "consent_withdrawn"

export type SendEligibility =
  { eligible: true } | { eligible: false; reason: SendBlock }

/** Suppression first, then a confirmed (double opt-in) marketing consent. */
export function sendEligibility(
  consent: Pick<ConsentRecord, "status"> | null,
  suppressed: boolean
): SendEligibility {
  if (suppressed) return { eligible: false, reason: "suppressed" }
  if (!consent) return { eligible: false, reason: "no_consent" }
  if (consent.status === "pending") {
    return { eligible: false, reason: "consent_pending" }
  }
  if (consent.status === "withdrawn") {
    return { eligible: false, reason: "consent_withdrawn" }
  }
  return { eligible: true }
}

export type AudiencePlan = {
  eligible: string[]
  excluded: Record<SendBlock, number>
  requested: number
}

/** Splits subject keys into the ones a mock send may reach and the excluded counts. */
export function planAudience(
  subjects: readonly string[],
  consentOf: (subject: string) => Pick<ConsentRecord, "status"> | null,
  isSuppressed: (subject: string) => boolean
): AudiencePlan {
  const unique = [...new Set(subjects)].sort()
  const excluded: Record<SendBlock, number> = {
    suppressed: 0,
    no_consent: 0,
    consent_pending: 0,
    consent_withdrawn: 0,
  }
  const eligible: string[] = []
  for (const s of unique) {
    const e = sendEligibility(consentOf(s), isSuppressed(s))
    if (e.eligible) eligible.push(s)
    else excluded[e.reason] += 1
  }
  return { eligible, excluded, requested: unique.length }
}

/** Constant-time compare of two hex hashes (length mismatch is simply false). */
function hashesEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
