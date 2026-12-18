/**
 * Money guards around supplier purchases (B109-01, IR-W2-92 M1 + M2).
 * Pure helpers, no I/O: the callers read the rows.
 */

/** Reason code (exception kind `price_changed`, order_ops stop reason). */
export const COST_OVER_AUTHORIZED = "supplier_cost_over_authorized"

/** Largest tolerance accepted from the environment (minor units). */
const MAX_TOLERANCE_MINOR = 1_000_000

/**
 * `SUPPLIER_COST_TOLERANCE_MINOR`: how far a supplier's confirmed cost may
 * exceed the governance-authorised expected cost, in minor units. Default 0.
 * A malformed or out-of-range value means 0 (strictest), never "no ceiling".
 */
export function costToleranceMinor(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.SUPPLIER_COST_TOLERANCE_MINOR
  if (raw === undefined || raw.trim() === "") return 0
  if (!/^\d{1,7}$/.test(raw.trim())) return 0
  const n = Number(raw.trim())
  return n <= MAX_TOLERANCE_MINOR ? n : 0
}

/**
 * True when the supplier confirmed a cost above what governance authorised
 * (`expected_cost_minor`) plus the tolerance. No confirmed cost = not over.
 */
export function costOverAuthorized(
  so: { expected_cost_minor: number; confirmed_cost_minor: number | null },
  toleranceMinor: number = costToleranceMinor()
): boolean {
  if (so.confirmed_cost_minor === null || so.confirmed_cost_minor === undefined)
    return false
  return (
    Number(so.confirmed_cost_minor) >
    Number(so.expected_cost_minor) + Math.max(toleranceMinor, 0)
  )
}

/** Supplier order statuses with no purchase at the supplier. */
const NOT_PURCHASED = new Set([
  "draft",
  "awaiting_approval",
  "blocked_by_policy",
  "cancelled",
  "rejected",
])
/** Submission states that mean "may exist at the supplier" (or about to be sent). */
const LIVE_SUBMISSION = new Set(["claimed", "sent", "uncertain", "accepted"])

type TraceSo = {
  id: string
  status: string
  submissions?: ReadonlyArray<{ state: string }>
}

/**
 * The first supplier order of a customer order that may be (or is about to
 * be) bought at the supplier, or null. Live: any status outside
 * draft/awaiting_approval/blocked_by_policy/cancelled/rejected, except a
 * `submission_pending` order whose attempts all ended `not_sent`/`rejected`
 * (waiting for a retry: nothing at the supplier, and the cancel request
 * parks the retry). A pre-purchase status with a claimed or sent attempt
 * counts as live too (fail closed).
 */
export function livePurchase<T extends TraceSo>(
  sos: ReadonlyArray<T>
): T | null {
  for (const so of sos) {
    const liveAttempt = (so.submissions ?? []).some((s) =>
      LIVE_SUBMISSION.has(s.state)
    )
    if (so.status === "cancelled" || so.status === "rejected") continue
    if (liveAttempt) return so
    if (NOT_PURCHASED.has(so.status) || so.status === "submission_pending")
      continue
    return so
  }
  return null
}
