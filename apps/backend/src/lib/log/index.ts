/**
 * One-line structured logs with identifiers only (first-shopping-journey.md
 * section 6): event IDs, event types, Medusa payment session IDs, order_ref,
 * Checkout Session IDs and short reason codes. Values that do not look like
 * such identifiers are dropped, so a payload, email or secret can never be
 * logged by mistake.
 *
 * B120-04 hardening: some secrets and personal data DO look like
 * identifiers (a signed order-link token `l1.…`, a Stripe client secret
 * `pi_…_secret_…`, a JWT, a national phone number `0176…`, a first name).
 * They are redacted by value pattern, and any field whose key names
 * personal data or a credential (email, phone, address, name, token,
 * secret, password, …) is redacted whatever its value.
 */
import { currentRequestId } from "../request-context"

const SAFE_VALUE = /^[A-Za-z0-9_.:-]{1,120}$/
const SECRET_LIKE = new RegExp(
  [
    "^(sk|rk|pk)_(live|test)_", // Stripe API keys
    "^whsec_", // Stripe webhook secret
    "_secret_", // Stripe client secret (pi_…_secret_…, seti_…_secret_…)
    "^l1\\.", // signed order-link token (lib/order-link.ts)
    "^eyJ[A-Za-z0-9_-]*\\.", // JWT
    "^bearer", // auth header value
    "^0\\d{6,}$", // national phone number (counts never start with 0)
    "^\\d{10,15}$", // international phone without + or 0 (no id or count has 10+ digits)
  ].join("|"),
  "i"
)
/**
 * Field keys that carry environment-variable NAMES (never values), e.g. the
 * stripe guard's `variables=STRIPE_LIVE_SECRET_KEY`. A name like that matches
 * the `_secret_` pattern, so such a value is shown only when it is upper-case
 * env-name shaped (a real Stripe client secret or key is lower case).
 */
const ENV_NAME_KEYS = new Set(["variable", "variables"])
const ENV_NAME_LIST = /^[A-Z][A-Z0-9_]{0,63}(:[A-Z][A-Z0-9_]{0,63})*$/
/** Field names whose value is personal data or a credential, whatever it looks like. */
const SENSITIVE_KEY =
  /(^|_)(e?mail|email_address|phone|tel|mobile|token|secret|password|passwd|pwd|address|street|city|postcode|postal_code|zip|first_name|last_name|full_name|customer_name|recipient|authorization|cookie|api_key|apikey|iban|card|ip)($|_)/i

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
    const envNames = ENV_NAME_KEYS.has(k) && ENV_NAME_LIST.test(s)
    if (
      SENSITIVE_KEY.test(k) ||
      !SAFE_VALUE.test(s) ||
      (!envNames && SECRET_LIKE.test(s))
    ) {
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
