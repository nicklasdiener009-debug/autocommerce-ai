import type { MeasurementEntryRow } from "../../../modules/commerce-analytics"
import type { OrderLineInput, RefundState } from "../types"
import type { MeasurementSource } from "./ports"
import { dayOf } from "./time"

/**
 * Refund state per order line (contract 8.1, D-033 (5)). Refunds are
 * `checked` when the order's Amsterdam capture day is on or before the
 * store's newest "refunds checked until" date: the newest `refund_minor`
 * entry of the line (entered by the report time) is the refunded amount
 * without VAT, and no entry means 0. After that date they are `unknown`.
 * A refund entered later for an older order lowers that order's month.
 */

const AMOUNT = /^(0|[1-9]\d*)$/
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Pure: refund states from the store's checked date and the line entries. */
export function refundStatesFrom(
  lines: OrderLineInput[],
  checked_until: string | null,
  refunds: MeasurementEntryRow[],
  now: Date
): Map<string, RefundState> {
  const by_line = new Map(lines.map((l) => [l.line_id, l]))
  const newest = new Map<string, MeasurementEntryRow>()
  for (const e of refunds) {
    const line = e.order_line_id ? by_line.get(e.order_line_id) : undefined
    if (!line || (e.store_id !== null && e.store_id !== line.store_id)) continue
    const t = new Date(e.entered_at).getTime()
    if (Number.isNaN(t) || t > now.getTime() || !AMOUNT.test(e.value)) continue
    const prev = newest.get(line.line_id)
    const pt = prev ? new Date(prev.entered_at).getTime() : -Infinity
    if (!prev || t > pt || (t === pt && cmp(e.id, prev.id) > 0))
      newest.set(line.line_id, e)
  }
  const out = new Map<string, RefundState>()
  for (const line of lines) {
    const checked =
      checked_until !== null && dayOf(line.captured_at) <= checked_until
    out.set(
      line.line_id,
      checked
        ? {
            status: "checked",
            amount_excl_vat: newest.get(line.line_id)?.value ?? "0",
          }
        : { status: "unknown" }
    )
  }
  return out
}

/** Reads the store's checked date and the lines' refund entries. */
export async function readRefunds(
  source: Pick<MeasurementSource, "refundsCheckedUntil" | "refundsForLines">,
  store_id: string,
  lines: OrderLineInput[],
  now: Date
): Promise<Map<string, RefundState>> {
  if (lines.length === 0) return new Map()
  const [checked_until, refunds] = await Promise.all([
    source.refundsCheckedUntil(store_id),
    source.refundsForLines(lines.map((l) => l.line_id)),
  ])
  return refundStatesFrom(lines, checked_until, refunds, now)
}
