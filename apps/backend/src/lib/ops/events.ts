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

/** Payload keys that must never appear in an event (checked by assertEventSafe). */
export const FORBIDDEN_PAYLOAD_KEYS = [
  "email",
  "name",
  "first_name",
  "last_name",
  "phone",
  "address",
  "address_1",
  "address_2",
  "postal_code",
  "city",
  "ip",
  "user_agent",
] as const

function hasForbiddenKey(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== "object") {
    return null
  }
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if ((FORBIDDEN_PAYLOAD_KEYS as readonly string[]).includes(key.toLowerCase())) {
      return key
    }
    const found = hasForbiddenKey(inner, depth + 1)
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
  const key = hasForbiddenKey(event.payload) ?? hasForbiddenKey(event.entity)
  if (key) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `event_personal_data: ${key}`)
  }
}
