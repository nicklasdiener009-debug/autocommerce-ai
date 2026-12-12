import type { MeasurementEntryRow } from "../../../../modules/commerce-analytics"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../checkout/constants"
import type { LedgerEntry } from "../../../finance/types"
import type {
  MeasurementSource,
  RawCostHistory,
  RawCostInput,
  RawOffer,
  RawOrder,
  RawRegion,
  RawVariantLink,
} from "../ports"

export const REGIONS: RawRegion[] = [
  { id: "reg_nl", currency_code: "eur", countries: ["nl"] },
  { id: "reg_de", currency_code: "eur", countries: ["de"] },
]

/** A captured order of store sc_1 in NL: one line, € 24.99, 21 % VAT. */
export function order(
  over: Partial<RawOrder> = {},
  captured_at = "2026-10-01T10:00:00.000Z"
): RawOrder {
  return {
    id: "order_1",
    sales_channel_id: "sc_1",
    region_id: "reg_nl",
    currency_code: "eur",
    shipping_total: 0,
    items: [
      {
        id: "line_1",
        product_id: "prod_1",
        variant_id: "variant_1",
        quantity: 1,
        total: 24.99,
        tax_lines: [{ rate: 21 }],
      },
    ],
    payment_collections: [
      {
        status: "completed",
        payments: [
          {
            provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
            captured_at,
            amount: 24.99,
          },
        ],
      },
    ],
    ...over,
  }
}

export const entry = (
  over: Partial<MeasurementEntryRow>
): MeasurementEntryRow => ({
  id: "ment_1",
  kind: "refund_minor",
  store_id: "sc_1",
  order_id: null,
  order_line_id: "line_1",
  value: "0",
  source_note_code: "invoice",
  entered_by: "user_1",
  entered_at: new Date("2026-10-05T00:00:00Z"),
  ...over,
})

export const OFFER: RawOffer = {
  id: "soffer_1",
  supplier_id: "sup_1",
  external_variant_id: "ext_1",
  variant_id: "variant_1",
}
export const LINK: RawVariantLink = {
  supplier_id: "sup_1",
  external_variant_id: "ext_1",
  link_id: "splink_1",
  variant_id: "variant_1",
}
export const history = (
  over: Partial<RawCostHistory> = {}
): RawCostHistory => ({
  id: "scost_1",
  offer_id: "soffer_1",
  new_currency: "eur",
  new_amount_minor: "800",
  cost_includes_vat: false,
  created_at: "2026-09-01T00:00:00Z",
  ...over,
})
export const input = (
  kind: RawCostInput["kind"],
  value: string,
  over: Partial<RawCostInput> = {}
): RawCostInput => ({
  id: `vcost_${kind}_${value}`,
  link_id: kind === "shipping_cost_minor" ? "splink_1" : null,
  market: "nl",
  kind,
  value,
  entered_at: "2026-09-01T00:00:00Z",
  ...over,
})

/** Shipping 3.95, fee 1.5 % + 0.25, all entered before the order. */
export const INPUTS = [
  input("shipping_cost_minor", "395"),
  input("payment_fee_bp", "150"),
  input("payment_fee_fixed_minor", "25"),
]

export type FakeData = {
  regions: RawRegion[]
  stores: string[]
  orders: RawOrder[]
  offers: RawOffer[]
  links: RawVariantLink[]
  history: RawCostHistory[]
  inputs: RawCostInput[]
  entries: MeasurementEntryRow[]
  checked: Record<string, string>
  ledger: LedgerEntry[]
}

/** A confirmed EUR chargeback of order_1 in store sc_1 (money out). */
export const ledgerEntry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: "fent_1",
  store_id: "sc_1",
  order_id: "order_1",
  supplier_order_id: null,
  refund_request_id: null,
  kind: "chargeback",
  amount_minor: -2499,
  currency: "eur",
  status: "confirmed",
  source: "stripe",
  source_ref: "dp_1",
  idempotency_key: "k_1",
  corrects_entry_id: null,
  occurred_at: new Date("2026-10-03T00:00:00Z"),
  recorded_at: new Date("2026-10-03T00:00:00Z"),
  recorded_by: "system",
  ...over,
})

/** An in-memory source that applies the same filters as the real one. */
export function fakeSource(over: Partial<FakeData> = {}) {
  const d: FakeData = {
    regions: REGIONS,
    stores: ["sc_1", "sc_2"],
    orders: [order()],
    offers: [OFFER],
    links: [LINK],
    history: [history()],
    inputs: INPUTS,
    entries: [],
    checked: {},
    ledger: [],
    ...over,
  }
  const calls: string[] = []
  const source: MeasurementSource = {
    regions: async () => d.regions,
    storeExists: async (id) => d.stores.includes(id),
    orders: async (f) => {
      calls.push(`orders:${f.store_id}:${f.region_ids.join(",")}`)
      return d.orders.filter(
        (o) =>
          o.sales_channel_id === f.store_id &&
          f.region_ids.includes(o.region_id ?? "")
      )
    },
    offers: async (ids) =>
      d.offers.filter((o) => ids.includes(o.variant_id ?? "")),
    variantLinks: async (ids) =>
      d.links.filter((l) => ids.includes(l.variant_id ?? "")),
    costHistory: async (ids) =>
      d.history.filter((h) => ids.includes(h.offer_id)),
    costInputs: async (ids) =>
      d.inputs.filter((i) => i.link_id === null || ids.includes(i.link_id)),
    entriesAsOf: async (kind, store_id, at) => {
      calls.push(`entriesAsOf:${kind}:${store_id}`)
      const newest = new Map<string, MeasurementEntryRow>()
      for (const e of d.entries) {
        if (
          e.kind !== kind ||
          e.store_id !== store_id ||
          e.entered_at.getTime() > at.getTime()
        )
          continue
        const key = `${e.store_id}|${e.order_line_id}`
        const p = newest.get(key)
        if (!p || e.entered_at > p.entered_at) newest.set(key, e)
      }
      return [...newest.values()]
    },
    refundsCheckedUntil: async (id) => d.checked[id] ?? null,
    refundsForLines: async (ids) =>
      d.entries.filter(
        (e) => e.kind === "refund_minor" && ids.includes(e.order_line_id ?? "")
      ),
    chargebackEntries: async (store_id, order_ids) => {
      calls.push(`chargebackEntries:${store_id}:${order_ids.join(",")}`)
      return d.ledger.filter(
        (e) =>
          e.store_id === store_id &&
          order_ids.includes(e.order_id ?? "") &&
          (e.kind === "chargeback" ||
            e.kind === "chargeback_reversal" ||
            e.kind === "correction")
      )
    },
  }
  return { source, calls, data: d }
}
