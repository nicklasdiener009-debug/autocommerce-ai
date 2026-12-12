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

/** Like `euroToMinor`, but "0" is allowed (a previous refund total can be 0). */
export function euroToMinorOrZero(text: string): string | null {
  if (/^0+(?:[.,]0{1,2})?$/.test(text.trim())) return "0"
  return euroToMinor(text)
}

/**
 * A new idempotency key for one refund form submit (4.7.1: 8-128 of
 * A-Za-z0-9_:.-). The page keeps it while the form is unchanged, so a retry
 * of the same submit reuses it and the server answers a replay.
 */
export function newRefundKey(random: () => string = defaultRandom): string {
  return `refund:${random()}`.replace(/[^A-Za-z0-9_:.-]/g, "").slice(0, 128)
}
function defaultRandom(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
}

/** i18n key (under acControl.chargebacks.errors) for a refund split error code the route answers; undefined for others. */
export const REFUND_ERROR_CODES = [
  "idempotency_key_reused",
  "refund_precondition_failed",
  "order_not_found",
  "order_not_measurable",
  "refund_exceeds_lines",
] as const
export function refundErrorKey(code: string | undefined): string | undefined {
  return code && (REFUND_ERROR_CODES as readonly string[]).includes(code)
    ? `acControl.chargebacks.errors.${code}`
    : undefined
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
  /** Store lines (4.7.1); order-gross amounts are null when the backend could not read them. */
  store_totals: {
    revenue: string
    orders_gross_minor: string | null
    chargebacks_net_minor: string
    orders_gross_after_chargebacks_minor: string | null
    flags: string[]
  } | null
  counted: {
    provider_id: string
    label: string
    paid_orders: number
    captured_minor: string | null
  }[]
  uncounted: { provider_id: string; uncounted_orders: number }[]
  unreadable_capture_orders: number
}

/** An amount that may be null; undefined when it is neither null nor a readable amount. */
const minorOrNull = (v: unknown): string | null | undefined =>
  v === null ? null : minorNumber(v) === null ? undefined : String(v)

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
      minorOrNull(totals.orders_gross_minor) !== undefined &&
      minorOrNull(totals.orders_gross_after_chargebacks_minor) !== undefined
        ? {
            revenue: String(totals.revenue),
            orders_gross_minor: minorOrNull(totals.orders_gross_minor) ?? null,
            chargebacks_net_minor: String(totals.chargebacks_net_minor),
            orders_gross_after_chargebacks_minor:
              minorOrNull(totals.orders_gross_after_chargebacks_minor) ?? null,
            flags: Array.isArray(totals.flags)
              ? totals.flags.filter((f): f is string => typeof f === "string")
              : [],
          }
        : null,
    counted: list(providers?.counted).map((c) => ({
      provider_id: String(c.provider_id ?? ""),
      label: String(c.label ?? ""),
      paid_orders: Number(c.paid_orders) || 0,
      captured_minor: minorOrNull(c.captured_minor) ?? null,
    })),
    uncounted: list(providers?.unknown).map((u) => ({
      provider_id: String(u.provider_id ?? ""),
      uncounted_orders: Number(u.uncounted_orders) || 0,
    })),
    unreadable_capture_orders:
      Number(providers?.unreadable_capture_orders) || 0,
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

export type RefundSplitView = {
  rule: string
  /** True when the server answered a replay of the same submit (nothing written again). */
  replayed: boolean
  /** The order's recorded refund after this submit: the next submit's expected previous total. */
  gross_refund_minor: string
  lines: {
    line_id: string
    gross_minor: string
    excl_vat_minor: string
    vat_minor: string
  }[]
}

/** Answer of POST /measurement/order-refunds (201 with the split, or 200 replay without lines). */
export function normalizeRefundSplit(
  data: unknown
): RefundSplitView | undefined {
  const d = obj(data)
  const gross = d?.gross_refund_minor ?? obj(d?.refund)?.gross_refund_minor
  if (!d || typeof d.rule !== "string" || typeof gross !== "string")
    return undefined
  return {
    rule: d.rule,
    replayed: d.replayed === true,
    gross_refund_minor: gross,
    lines: list(d.lines).map((l) => ({
      line_id: String(l.line_id ?? ""),
      gross_minor: String(l.gross_minor ?? ""),
      excl_vat_minor: String(l.excl_vat_minor ?? ""),
      vat_minor: String(l.vat_minor ?? ""),
    })),
  }
}
