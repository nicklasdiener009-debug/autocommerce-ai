import type { MeasurementEntryRow } from "../../../modules/commerce-analytics"
import type {
  EntryKind,
  MeasurementLabel,
  MissingReason,
  OrderLineCosts,
  OrderLineInput,
} from "../types"
import type {
  MeasurementSource,
  RawCostHistory,
  RawCostInput,
  RawOffer,
  RawVariantLink,
} from "./ports"

/**
 * Costs valid on the order date (contract 8.1, spike 3.1). Estimates come
 * from the append-only tables, newest row strictly before capture:
 * - unit cost: `supplier_cost_history` of the variant's one current supplier
 *   offer (`supplier_reported`, so `estimated`);
 * - shipping: `validation_cost_input` of the offer's link and the market;
 * - payment fee: the market's `payment_fee_bp` and `payment_fee_fixed_minor`.
 * A later change therefore never alters an older order.
 *
 * An entered `measurement_entry` for the order line (newest as of the report
 * time) overrides the estimate and is `actual`. Accepted by the PROMPT-008
 * lead (review of c95d787): `supplier_cost_minor` and `shipping_cost_minor`
 * are per unit (as `OrderLineCosts` and validation's shipping input);
 * `payment_fee_minor` is the line's share of the real fee (how a partly
 * entered order is treated: `feeShares`). Entries are read for the report's
 * store only (POST entries requires `store_id`); entries without an order
 * line are not used. A variant with more than one supplier offer has no
 * known cost (`supplier_cost_missing`).
 */

export const LINE_ENTRY_KINDS = [
  "supplier_cost_minor",
  "shipping_cost_minor",
  "payment_fee_minor",
] as const satisfies readonly EntryKind[]

export type LineEntryKind = (typeof LINE_ENTRY_KINDS)[number]

export type LineCosts = {
  costs: OrderLineCosts
  /** An entered payment fee for this line, used as its fee share. */
  fee_share_entered: string | null
}

export type CostData = {
  offers: RawOffer[]
  links: RawVariantLink[]
  history: RawCostHistory[]
  inputs: RawCostInput[]
  entries: Record<LineEntryKind, MeasurementEntryRow[]>
}

const AMOUNT = /^(0|[1-9]\d*)$/
const ms = (t: string | Date) => new Date(t).getTime()
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The newest row strictly before `before`; ties by the larger ID. */
function newestBefore<T extends { id: string }>(
  rows: T[],
  time: (r: T) => string | Date,
  before: number
): T | null {
  let best: T | null = null
  for (const r of rows) {
    const t = ms(time(r))
    if (Number.isNaN(t) || t >= before) continue
    if (
      best === null ||
      t > ms(time(best)) ||
      (t === ms(time(best)) && cmp(r.id, best.id) > 0)
    )
      best = r
  }
  return best
}

/** Newest usable entry per order line: same store or no store, valid amount. */
function entriesByLine(
  rows: MeasurementEntryRow[],
  lines: Map<string, OrderLineInput>
): Map<string, MeasurementEntryRow> {
  const out = new Map<string, MeasurementEntryRow>()
  for (const e of rows) {
    const line = e.order_line_id ? lines.get(e.order_line_id) : undefined
    if (!line || (e.store_id !== null && e.store_id !== line.store_id)) continue
    if (!AMOUNT.test(e.value)) continue
    const prev = out.get(line.line_id)
    const t = ms(e.entered_at)
    if (
      !prev ||
      t > ms(prev.entered_at) ||
      (t === ms(prev.entered_at) && cmp(e.id, prev.id) > 0)
    )
      out.set(line.line_id, e)
  }
  return out
}

type Unit = {
  value: string | null
  reason: MissingReason | null
  label: MeasurementLabel
}

function supplierUnitCost(row: RawCostHistory | null): Unit {
  if (!row)
    return { value: null, reason: "supplier_cost_missing", label: "incomplete" }
  if (String(row.new_currency).toLowerCase() !== "eur")
    return { value: null, reason: "cost_not_eur", label: "incomplete" }
  if (row.cost_includes_vat !== false)
    return { value: null, reason: "cost_includes_vat", label: "incomplete" }
  if (!AMOUNT.test(String(row.new_amount_minor)))
    return { value: null, reason: "supplier_cost_missing", label: "incomplete" }
  return {
    value: String(row.new_amount_minor),
    reason: null,
    label: "estimated",
  }
}

/** Pure: the costs of each line from already-read rows. */
export function costsFrom(
  lines: OrderLineInput[],
  data: CostData
): Map<string, LineCosts> {
  const by_line = new Map(lines.map((l) => [l.line_id, l]))
  const entered = {
    supplier_cost_minor: entriesByLine(
      data.entries.supplier_cost_minor,
      by_line
    ),
    shipping_cost_minor: entriesByLine(
      data.entries.shipping_cost_minor,
      by_line
    ),
    payment_fee_minor: entriesByLine(data.entries.payment_fee_minor, by_line),
  }
  const offers_of = new Map<string, RawOffer[]>()
  for (const o of data.offers) {
    if (!o.variant_id) continue
    offers_of.set(o.variant_id, [...(offers_of.get(o.variant_id) ?? []), o])
  }
  const link_of = new Map<string, string>()
  for (const l of data.links)
    link_of.set(`${l.supplier_id}\u0000${l.external_variant_id}`, l.link_id)
  const history_of = new Map<string, RawCostHistory[]>()
  for (const h of data.history)
    history_of.set(h.offer_id, [...(history_of.get(h.offer_id) ?? []), h])

  const out = new Map<string, LineCosts>()
  for (const line of lines) {
    const at = ms(line.captured_at)
    const candidates = offers_of.get(line.variant_id) ?? []
    // Two suppliers for one variant: which one shipped is unknown.
    const offer = candidates.length === 1 ? candidates[0] : null
    const link_id = offer
      ? (link_of.get(
          `${offer.supplier_id}\u0000${offer.external_variant_id}`
        ) ?? null)
      : null

    const cost_entry = entered.supplier_cost_minor.get(line.line_id)
    const unit: Unit = cost_entry
      ? { value: cost_entry.value, reason: null, label: "actual" }
      : supplierUnitCost(
          offer
            ? newestBefore(
                history_of.get(offer.id) ?? [],
                (h) => h.created_at,
                at
              )
            : null
        )

    const ship_entry = entered.shipping_cost_minor.get(line.line_id)
    const ship_row = link_id
      ? newestBefore(
          data.inputs.filter(
            (i) =>
              i.kind === "shipping_cost_minor" &&
              i.link_id === link_id &&
              i.market === line.market &&
              AMOUNT.test(i.value)
          ),
          (i) => i.entered_at,
          at
        )
      : null

    const fee_entry = entered.payment_fee_minor.get(line.line_id)
    const feeRow = (kind: RawCostInput["kind"]) =>
      newestBefore(
        data.inputs.filter(
          (i) =>
            i.kind === kind &&
            i.link_id === null &&
            i.market === line.market &&
            AMOUNT.test(i.value)
        ),
        (i) => i.entered_at,
        at
      )
    const bp = fee_entry ? null : feeRow("payment_fee_bp")
    const fixed = fee_entry ? null : feeRow("payment_fee_fixed_minor")
    const fee_rule = bp && fixed ? { bp: bp.value, fixed: fixed.value } : null

    out.set(line.line_id, {
      costs: {
        unit_cost: unit.value,
        unit_cost_reason: unit.reason,
        unit_cost_label: unit.label,
        unit_shipping: ship_entry
          ? ship_entry.value
          : (ship_row?.value ?? null),
        unit_shipping_label: ship_entry
          ? "actual"
          : ship_row
            ? "estimated"
            : "incomplete",
        fee_bp: fee_entry ? "0" : (fee_rule?.bp ?? null),
        fee_fixed: fee_entry ? fee_entry.value : (fee_rule?.fixed ?? null),
        fee_label: fee_entry ? "actual" : fee_rule ? "estimated" : "incomplete",
      },
      fee_share_entered: fee_entry ? fee_entry.value : null,
    })
  }
  return out
}

/** Reads every row the costs of these lines depend on, then `costsFrom`. */
export async function readCosts(
  source: Pick<
    MeasurementSource,
    "offers" | "variantLinks" | "costHistory" | "costInputs" | "entriesAsOf"
  >,
  lines: OrderLineInput[],
  now: Date
): Promise<Map<string, LineCosts>> {
  if (lines.length === 0) return new Map()
  // One measurement covers one store; entries are read for that store only.
  const store_id = lines[0].store_id
  const variant_ids = [...new Set(lines.map((l) => l.variant_id))].sort()
  const [offers, links, ...entries] = await Promise.all([
    source.offers(variant_ids),
    source.variantLinks(variant_ids),
    ...LINE_ENTRY_KINDS.map((k) => source.entriesAsOf(k, store_id, now)),
  ])
  const offer_ids = offers.map((o) => o.id)
  const link_ids = [...new Set(links.map((l) => l.link_id))].sort()
  const [history, inputs] = await Promise.all([
    offer_ids.length ? source.costHistory(offer_ids) : Promise.resolve([]),
    source.costInputs(link_ids),
  ])
  return costsFrom(lines, {
    offers,
    links,
    history,
    inputs,
    entries: {
      supplier_cost_minor: entries[0],
      shipping_cost_minor: entries[1],
      payment_fee_minor: entries[2],
    },
  })
}
