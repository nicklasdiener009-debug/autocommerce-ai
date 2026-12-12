/**
 * AG-012-06: pure helpers for the pricing screen. They only read what the
 * pricing admin routes answered (AG-012-02/02d/03) and decide nothing: the
 * backend still enforces governance, four-eyes approval and margin rules.
 */

/** Error codes the pricing routes answer; each has text under acControl.pricing.errors. */
export const PRICING_ERROR_CODES = [
  "cost_changed_since_proposal",
  "supplier_check_unavailable",
  "rollback_not_head",
  "rollback_below_margin",
  "price_changed",
  "proposal_not_open",
  "price_busy",
  "approval_required",
  "governance_denied",
  "nothing_to_roll_back",
  "store_price_missing",
  "forbidden",
  "not_found",
] as const

/** i18n key for a known error code, else undefined (the generic failure text is shown). */
export function pricingErrorKey(code: string | undefined): string | undefined {
  return code && (PRICING_ERROR_CODES as readonly string[]).includes(code)
    ? `acControl.pricing.errors.${code}`
    : undefined
}

/** Basis points as a percent string ("2550" -> "25.5 %"); "—" when not a safe integer. */
export function formatBp(bp: number | null | undefined): string {
  if (typeof bp !== "number" || !Number.isSafeInteger(bp)) return "—"
  const sign = bp < 0 ? "-" : ""
  const abs = Math.abs(bp)
  const whole = Math.floor(abs / 100)
  const frac = abs % 100
  return `${sign}${whole}${frac ? `.${String(frac).padStart(2, "0").replace(/0$/, "")}` : ""} %`
}

export type ProposalLike = { status: string }

/** Only an open (`proposed`) proposal can be applied or rejected. */
export const canDecide = (p: ProposalLike): boolean => p.status === "proposed"

export type HistoryLike = {
  id: string
  variant_id: string
  region_id: string | null
}

/**
 * Ids of the history entries that are the newest change of their price
 * (variant + region). The list comes newest first; the route still refuses
 * a rollback of any other entry (`rollback_not_head`), the screen only
 * disables the button with the reason.
 */
export function headHistoryIds(entries: readonly HistoryLike[]): Set<string> {
  const seen = new Set<string>()
  const heads = new Set<string>()
  for (const e of entries) {
    const k = `${e.variant_id}|${e.region_id ?? ""}`
    if (seen.has(k)) continue
    seen.add(k)
    heads.add(e.id)
  }
  return heads
}

/** An approval id the apply route takes (same alphabet as route ids); "" means none. */
export function approvalIdOrNull(v: string): string | null | undefined {
  const s = v.trim()
  if (s === "") return null
  return /^[A-Za-z0-9_-]{1,128}$/.test(s) ? s : undefined
}
