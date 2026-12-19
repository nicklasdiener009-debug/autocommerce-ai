import { csvInteger, csvText } from "../finance/csv"

/**
 * CSV exports for the owner (B142-06): orders, refunds and exceptions of one
 * store and period. RFC 4180 and spreadsheet-injection safe (same helpers as
 * the ledger export). Personal data is limited to what support needs to find
 * an order: the buyer's e-mail and shipping name on the orders export. Refunds
 * and exceptions carry ids, codes, amounts and times only (exception evidence
 * and free text are not exported).
 */
export const EXPORT_KINDS = ["orders", "refunds", "exceptions"] as const
export type ExportKind = (typeof EXPORT_KINDS)[number]
export const EXPORT_MAX_ROWS = 5000

export const ORDER_COLUMNS = [
  "order_id",
  "display_id",
  "created_at",
  "status",
  "currency",
  "total_minor",
  "country",
  "customer_email",
  "shipping_name",
] as const
export const REFUND_COLUMNS = [
  "refund_id",
  "order_id",
  "return_request_id",
  "created_at",
  "status",
  "reason_code",
  "currency",
  "amount_minor",
  "provider_refund_id",
  "outcome_code",
] as const
export const EXCEPTION_COLUMNS = [
  "exception_id",
  "kind",
  "severity",
  "status",
  "order_id",
  "reason_code",
  "responsible_role",
  "attempts",
  "created_at",
  "resolved_at",
] as const

const iso = (d: Date | string | null | undefined) =>
  d == null ? "" : new Date(d).toISOString()
const line = (cells: string[]) => cells.join(",")
const csv = (cols: readonly string[], rows: string[]) =>
  [cols.join(","), ...rows].join("\r\n") + "\r\n"

export type OrderExportRow = {
  id: string
  display_id: number | null
  created_at: Date | string
  status: string | null
  currency_code: string | null
  /** Major units from Medusa (EUR 12.95), converted to minor here. */
  total: number | null
  email: string | null
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    country_code?: string | null
  } | null
}

/** Whole cents from a major-unit amount, exact for two decimals. */
export const toMinor = (major: number | null | undefined) =>
  Math.round(Number(major ?? 0) * 100)

export function ordersCsv(rows: readonly OrderExportRow[]): string {
  return csv(
    ORDER_COLUMNS,
    rows.map((o) =>
      line([
        csvText(o.id),
        csvInteger(o.display_id ?? 0),
        csvText(iso(o.created_at)),
        csvText(o.status),
        csvText(o.currency_code),
        csvInteger(toMinor(o.total)),
        csvText(o.shipping_address?.country_code),
        csvText(o.email),
        csvText(
          [o.shipping_address?.first_name, o.shipping_address?.last_name]
            .filter(Boolean)
            .join(" ")
        ),
      ])
    )
  )
}

export function refundsCsv(
  rows: readonly {
    id: string
    order_id: string
    return_request_id: string | null
    created_at?: Date | string | null
    status: string
    reason_code: string
    currency: string
    amount_minor: number
    provider_refund_id: string | null
    outcome_code: string | null
  }[]
): string {
  return csv(
    REFUND_COLUMNS,
    rows.map((r) =>
      line([
        csvText(r.id),
        csvText(r.order_id),
        csvText(r.return_request_id),
        csvText(iso(r.created_at)),
        csvText(r.status),
        csvText(r.reason_code),
        csvText(r.currency),
        csvInteger(r.amount_minor),
        csvText(r.provider_refund_id),
        csvText(r.outcome_code),
      ])
    )
  )
}

export function exceptionsCsv(
  rows: readonly {
    id: string
    kind: string
    severity: string
    status: string
    order_id: string | null
    reason_code: string
    responsible_role: string
    attempts: number
    created_at: Date | string
    resolved_at: Date | string | null
  }[]
): string {
  return csv(
    EXCEPTION_COLUMNS,
    rows.map((e) =>
      line([
        csvText(e.id),
        csvText(e.kind),
        csvText(e.severity),
        csvText(e.status),
        csvText(e.order_id),
        csvText(e.reason_code),
        csvText(e.responsible_role),
        csvInteger(e.attempts),
        csvText(iso(e.created_at)),
        csvText(iso(e.resolved_at)),
      ])
    )
  )
}

/** Keeps rows whose time is inside [from, to] (either bound optional). */
export function inRange<T>(
  rows: readonly T[],
  at: (r: T) => Date | string | null | undefined,
  from?: string,
  to?: string
): T[] {
  const lo = from ? Date.parse(from) : -Infinity
  const hi = to ? Date.parse(to) : Infinity
  return rows.filter((r) => {
    const v = at(r)
    const t = v == null ? NaN : new Date(v).getTime()
    return t >= lo && t <= hi
  })
}
