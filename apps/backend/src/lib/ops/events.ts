import { MedusaError } from "@medusajs/framework/utils"

/**
 * Cross-system business events (commerce-operations.md section 2.4, frozen v1).
 * CEO-owned: workers import these types and never edit this file.
 *
 * Producers write their own state first, then emit through the Medusa event
 * bus with `event_name = type`. Delivery is at-least-once: consumers dedupe on
 * `event_id`, and irreversible actions are keyed by their own idempotency key,
 * never by the event, so a replay cannot repeat them.
 */
export type AcEvent<T extends string = string, P = Record<string, unknown>> = {
  event_id: string
  type: T
  version: 1
  occurred_at: string
  source: string
  store_id: string | null
  correlation_id: string
  idempotency_key: string
  entity: Record<string, string>
  /** No personal data: no names, e-mails, addresses or phone numbers. */
  payload: P
}

export const AC_EVENT_TYPE = /^ac\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/

/**
 * Words that must never appear in an event key. Keys are split on "_" and
 * camelCase boundaries and compared word by word, so customer_email,
 * shipping_address, phoneNumber and access_token are caught while capacity
 * or token_count are not.
 */
export const FORBIDDEN_KEY_WORDS = [
  "email",
  "phone",
  "address",
  "postal",
  "postcode",
  "zip",
  "city",
  "street",
  "ip",
  "useragent",
  "password",
  "secret",
  "iban",
] as const

/** Multi-word keys that are forbidden as a whole (after normalising). */
const FORBIDDEN_KEYS = new Set([
  "name",
  "first_name",
  "last_name",
  "full_name",
  "customer_name",
  "user_agent",
  "access_token",
  "token",
  "card_number",
  "card",
])

const EMAIL_VALUE = /[^\s@]+@[^\s@]+\.[^\s@]+/
/** Phone-like text: a leading + or a 0 followed by digits with typical separators (spaces, dashes, brackets). */
const PHONE_VALUE = /(^|\s)(\+\d[\d\s().-]{7,}\d|0\d{1,4}[\s-]\d[\d\s-]{5,}\d)(?=$|\s|[.,;])/

function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function keyIsForbidden(key: string): boolean {
  const normalised = words(key).join("_")
  if (FORBIDDEN_KEYS.has(normalised)) {
    return true
  }
  const parts = normalised.split("_")
  if ((FORBIDDEN_KEY_WORDS as readonly string[]).some((w) => parts.includes(w))) {
    return true
  }
  // "user_agent" and "access_token"-style suffixes
  return normalised.endsWith("_token") || normalised.endsWith("user_agent")
}

function findPersonalData(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || value === undefined) {
    return null
  }
  if (typeof value === "string") {
    return EMAIL_VALUE.test(value) ? "email_value" : PHONE_VALUE.test(value) ? "phone_value" : null
  }
  if (typeof value !== "object") {
    return null
  }
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (keyIsForbidden(key)) {
      return key
    }
    const found = findPersonalData(inner, depth + 1)
    if (found) {
      return found
    }
  }
  return null
}

/** Throws when the envelope is malformed or the payload carries personal-data keys. */
export function assertEventSafe(event: AcEvent): void {
  if (!AC_EVENT_TYPE.test(event.type)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `invalid_event_type: ${event.type}`)
  }
  if (event.version !== 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_event_version")
  }
  for (const field of ["event_id", "source", "correlation_id", "idempotency_key", "occurred_at"] as const) {
    if (typeof event[field] !== "string" || event[field].length === 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `invalid_event_${field}`)
    }
  }
  if (Number.isNaN(Date.parse(event.occurred_at))) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_event_occurred_at")
  }
  const key = findPersonalData(event.payload) ?? findPersonalData(event.entity)
  if (key) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `event_personal_data: ${key}`)
  }
}
