/**
 * One-line structured logs with identifiers only (first-shopping-journey.md
 * section 6): event IDs, event types, Medusa payment session IDs, order_ref,
 * Checkout Session IDs and short reason codes. Values that do not look like
 * such identifiers are dropped, so a payload, email or secret can never be
 * logged by mistake.
 */
import { currentRequestId } from "./request-context"

const SAFE_VALUE = /^[A-Za-z0-9_.:-]{1,120}$/
const SECRET_LIKE = /^(sk|rk|pk)_(live|test)_|^whsec_/

export function formatLog(
  scope: string,
  event: string,
  fields: Record<string, unknown>
): string {
  const parts: string[] = []
  // Inside an HTTP request, add its id unless the caller set one explicitly.
  const requestId = currentRequestId()
  const all =
    requestId && fields.request_id === undefined
      ? { ...fields, request_id: requestId }
      : fields
  for (const [k, v] of Object.entries(all)) {
    if (v === undefined || v === null) {
      continue
    }
    const s = String(v)
    if (!SAFE_VALUE.test(s) || SECRET_LIKE.test(s)) {
      parts.push(`${k}=[redacted]`)
      continue
    }
    parts.push(`${k}=${s}`)
  }
  return `[${scope}] ${event}${parts.length ? " " + parts.join(" ") : ""}`
}
