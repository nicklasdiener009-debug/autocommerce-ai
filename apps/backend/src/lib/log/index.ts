/**
 * One-line structured logs with identifiers only (first-shopping-journey.md
 * section 6): event IDs, event types, Medusa payment session IDs, order_ref,
 * Checkout Session IDs and short reason codes. Values that do not look like
 * such identifiers are dropped, so a payload, email or secret can never be
 * logged by mistake.
 */
import { currentRequestId } from "../request-context"

const SAFE_VALUE = /^[A-Za-z0-9_.:-]{1,120}$/
// B128-02: `l1.<exp>.<mac>` order-link tokens pass SAFE_VALUE; never log them.
const SECRET_LIKE = /^(sk|rk|pk)_(live|test)_|^whsec_|^l1\.\d+\./

export function formatLog(
  scope: string,
  event: string,
  fields: Record<string, unknown>
): string {
  const parts: string[] = []
  const requestId = currentRequestId()
  for (const [k, v] of Object.entries(fields)) {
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
  if (requestId) {
    parts.push(`request_id=${requestId}`)
  }
  return `[${scope}] ${event}${parts.length ? " " + parts.join(" ") : ""}`
}
