/**
 * AG-008-07: pure helpers for the chargebacks and refunds page. They only
 * read what the backend answered (contract 4.7.1) and never compute money
 * beyond turning an entered euro amount into the minor-unit string the
 * refund split route takes.
 */

/** "12.50" or "12,5" (euro) to minor units as the route's string; null when not a positive amount with at most 2 decimals. */
export function euroToMinor(text: string): string | null {
  const m = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!m) return null
  const minor = `${m[1]}${(m[2] ?? "").padEnd(2, "0")}`.replace(/^0+(?=\d)/, "")
  return minor === "0" ? null : minor
}

/** A report amount (a string of an integer, possibly negative) as a safe integer, else null. */
export function minorNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isSafeInteger(v) ? v : null
  if (typeof v !== "string" || !/^-?\d{1,15}$/.test(v)) return null
  const n = Number(v)
  return Number.isSafeInteger(n) ? n : null
}

export type ChargebackLine = {
  orders_with_chargebacks: number
  chargebacks_minor: string
  reversals_minor: string
  net_minor: string
  unconfirmed_entries: number
  other_currency_entries: number
}

export type ReportView = {
  id: string
  period_from?: string
  period_to?: string
  rule_version?: string
  chargebacks: ChargebackLine | null
  store_totals: {
    revenue: string
    chargebacks_net_minor: string
    revenue_after_chargebacks: string
  } | null
  counted: { provider_id: string; label: string; paid_orders: number }[]
  uncounted: { provider_id: string; uncounted_orders: number }[]
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.map(obj).filter((x): x is Record<string, unknown> => !!x)
    : []
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined

/** `{report: {id, body}}` (POST and GET /measurement/reports) to what the page shows; undefined when it is not a report. */
export function normalizeReport(data: unknown): ReportView | undefined {
  const report = obj(obj(data)?.report)
  const body = obj(report?.body)
  if (!report || !body || typeof report.id !== "string") return undefined
  const cb = obj(body.chargebacks)
  const totals = obj(body.store_totals)
  const providers = obj(body.payment_providers)
  const chargebacks: ChargebackLine | null =
    cb &&
    minorNumber(cb.chargebacks_minor) !== null &&
    minorNumber(cb.reversals_minor) !== null &&
    minorNumber(cb.net_minor) !== null
      ? {
          orders_with_chargebacks: Number(cb.orders_with_chargebacks) || 0,
          chargebacks_minor: String(cb.chargebacks_minor),
          reversals_minor: String(cb.reversals_minor),
          net_minor: String(cb.net_minor),
          unconfirmed_entries: Number(cb.unconfirmed_entries) || 0,
          other_currency_entries: Number(cb.other_currency_entries) || 0,
        }
      : null
  return {
    id: report.id,
    period_from: str(report.period_from),
    period_to: str(report.period_to),
    rule_version: str(report.rule_version),
    chargebacks,
    store_totals:
      totals &&
      minorNumber(totals.revenue) !== null &&
      minorNumber(totals.chargebacks_net_minor) !== null &&
      minorNumber(totals.revenue_after_chargebacks) !== null
        ? {
            revenue: String(totals.revenue),
            chargebacks_net_minor: String(totals.chargebacks_net_minor),
            revenue_after_chargebacks: String(totals.revenue_after_chargebacks),
          }
        : null,
    counted: list(providers?.counted).map((c) => ({
      provider_id: String(c.provider_id ?? ""),
      label: String(c.label ?? ""),
      paid_orders: Number(c.paid_orders) || 0,
    })),
    uncounted: list(providers?.unknown).map((u) => ({
      provider_id: String(u.provider_id ?? ""),
      uncounted_orders: Number(u.uncounted_orders) || 0,
    })),
  }
}

/** Reconciliation codes about chargebacks (4.7.1), shown first on this page. */
export const CHARGEBACK_CODES = [
  "chargebacks_exceed_captures",
  "chargeback_reversal_unmatched",
] as const

/** Codes that decide whether chargebacks can be trusted: the two above and the ones that hide them. */
export function chargebackFlags<T extends { code: string }>(
  discrepancies: readonly T[]
): T[] {
  const wanted: readonly string[] = [
    ...CHARGEBACK_CODES,
    "customer_currency_mismatch",
    "medusa_facts_missing",
    "refunds_exceed_captures",
  ]
  return discrepancies.filter((d) => wanted.includes(d.code))
}

/**
 * A fresh idempotency key for one refund attempt (`A-Z a-z 0-9 _ : . -`,
 * 8-128 characters, as the route requires). Kept while the inputs stay the
 * same, so a resend of the same attempt is a replay, not a second refund.
 */
export function newRefundKey(
  uuid: () => string = () =>
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`
): string {
  return `refund:${uuid().replace(/[^A-Za-z0-9_:.-]/g, "")}`.slice(0, 128)
}

/** Euro text for the "refund so far" field: "" or "0" means none ("0"). */
export function previousRefundMinor(text: string): string | null {
  const t = text.trim()
  if (t === "" || /^0+(?:[.,]0{1,2})?$/.test(t)) return "0"
  return euroToMinor(t)
}

export type RefundSplitView = {
  rule: string
  replayed: boolean
  gross_refund_minor: string
  lines: {
    line_id: string
    gross_minor: string
    excl_vat_minor: string
    vat_minor: string
  }[]
}

/** Answer of POST /measurement/order-refunds; the split lines as the server computed them. */
export function normalizeRefundSplit(
  data: unknown
): RefundSplitView | undefined {
  const d = obj(data)
  if (
    !d ||
    typeof d.rule !== "string" ||
    typeof d.gross_refund_minor !== "string"
  )
    return undefined
  return {
    rule: d.rule,
    replayed: d.replayed === true,
    gross_refund_minor: d.gross_refund_minor,
    lines: list(d.lines).map((l) => ({
      line_id: String(l.line_id ?? ""),
      gross_minor: String(l.gross_minor ?? ""),
      excl_vat_minor: String(l.excl_vat_minor ?? ""),
      vat_minor: String(l.vat_minor ?? ""),
    })),
  }
}
