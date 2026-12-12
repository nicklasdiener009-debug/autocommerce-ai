import { assertEventSafe, type AcEvent } from "../ops/events"

/**
 * A copy of approval params an admin can read (review M3): same structure,
 * but every key or string value that the event personal-data rule
 * (`assertEventSafe`, events.ts) would reject is replaced by "[redacted]".
 * Key text that looks like an e-mail address or phone number is replaced by
 * "[redacted]_<n>". Reusing that rule keeps one definition of personal data. The approval hash
 * is still computed over the full params, so redaction never changes what is
 * bound.
 */
export const REDACTED = "[redacted]"

const probe = (payload: Record<string, unknown>): boolean => {
  const event: AcEvent = {
    event_id: "probe",
    type: "ac.governance.probe",
    version: 1,
    occurred_at: "2026-01-01T00:00:00.000Z",
    source: "governance",
    store_id: null,
    correlation_id: "probe",
    idempotency_key: "probe",
    entity: {},
    payload,
  }
  try {
    assertEventSafe(event)
    return true
  } catch {
    return false
  }
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 32) return REDACTED
  if (typeof value === "string") return probe({ v: value }) ? value : REDACTED
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    let hidden = 0
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Review SEC-0915-16: the key text itself may be an e-mail address or a
      // phone number ({"jane@example.com": 1}); then the key is replaced too.
      if (!probe({ v: k })) {
        hidden += 1
        out[`${REDACTED}_${hidden}`] = REDACTED
        continue
      }
      out[k] = probe({ [k]: null }) ? redactValue(v, depth + 1) : REDACTED
    }
    return out
  }
  return value
}

export function redactParams(
  params: Record<string, unknown>
): Record<string, unknown> {
  return redactValue(params, 0) as Record<string, unknown>
}
