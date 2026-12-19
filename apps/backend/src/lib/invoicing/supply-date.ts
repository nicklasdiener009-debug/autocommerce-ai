/**
 * Which date an invoice prints next to its issue date (B165-03, following the
 * B162-05 tax self-review; self-reviewed against official sources, not by an
 * accountant).
 *
 * VAT Directive 2006/112/EC art. 226(7): the date of supply, or the date the
 * payment on account was made, where it differs from the issue date. Art. 65:
 * when payment comes before the goods are supplied, VAT becomes chargeable on
 * receipt of the payment. So:
 * - every supplier order of the order has shipped (or was cancelled/rejected,
 *   with at least one shipped): "delivery", the date the last one shipped
 *   (its first transition to shipped or delivered);
 * - otherwise (nothing shipped yet, partly shipped, unknown): "payment", the
 *   date the payment was captured. The invoice says so instead of showing the
 *   order date as a delivery date.
 * An issued invoice is immutable: this only decides the date of a new one.
 */
export type SupplyDateKind = "delivery" | "payment"

export type SupplyDate = { kind: SupplyDateKind; date: string }

export type ShipmentFacts = {
  supplier_orders: { id: string; status: string }[]
  transitions: {
    supplier_order_id: string
    to_status: string
    at: string | Date
  }[]
}

const SHIPPED = new Set(["shipped", "delivered"])
const NOT_SHIPPING = new Set(["cancelled", "rejected"])

const day = (v: string | Date) => new Date(v).toISOString().slice(0, 10)
const valid = (v: unknown): v is string | Date =>
  (typeof v === "string" || v instanceof Date) &&
  !Number.isNaN(new Date(v).getTime())

/** The last ship date when the whole order has shipped, else null. */
export function shippedDateOf(f: ShipmentFacts): string | null {
  let last: number | null = null
  for (const so of f.supplier_orders) {
    if (NOT_SHIPPING.has(so.status)) continue
    if (!SHIPPED.has(so.status)) return null
    const times = f.transitions
      .filter(
        (t) =>
          t.supplier_order_id === so.id &&
          SHIPPED.has(t.to_status) &&
          valid(t.at)
      )
      .map((t) => new Date(t.at).getTime())
    // Shipped without a recorded transition: no evidence of the date.
    if (!times.length) return null
    const first = Math.min(...times)
    last = last === null ? first : Math.max(last, first)
  }
  return last === null ? null : day(new Date(last))
}

/**
 * `paid_at`: the latest captured payment (the caller falls back to the order
 * date when no capture time is recorded).
 */
export function supplyDateOf(
  shipments: ShipmentFacts | null,
  paid_at: string | Date
): SupplyDate {
  const shipped = shipments ? shippedDateOf(shipments) : null
  return shipped
    ? { kind: "delivery", date: shipped }
    : { kind: "payment", date: day(paid_at) }
}

/** Latest `captured_at` over the order's payments, or null. */
export function capturedAtOf(order: any): string | null {
  const times = (order?.payment_collections ?? [])
    .flatMap((c: any) => c?.payments ?? [])
    .map((p: any) => p?.captured_at)
    .filter(valid)
    .map((v: string | Date) => new Date(v).getTime())
  return times.length ? new Date(Math.max(...times)).toISOString() : null
}
