import type { MeasurementEntryRow } from "../../../modules/commerce-analytics"
import type { LedgerEntry } from "../../finance/types"
import type { EntryKind, Market } from "../types"

/**
 * What the measurement reads need from Medusa and our modules. The raw
 * shapes are what `query.graph` and the module list readers return; the
 * read functions validate them before any rule runs. Only reads: nothing
 * here writes a price, a publication status or an order.
 */

/** A Medusa amount: number, decimal string or BigNumber-like object. */
export type RawAmount = unknown

export type RawOrder = {
  id: string
  sales_channel_id?: string | null
  region_id?: string | null
  currency_code?: string | null
  shipping_total?: RawAmount
  /** order-contribution-v2: what each shipping method charged and its VAT. */
  shipping_methods?:
    | {
        id: string
        total?: RawAmount
        tax_total?: RawAmount
        tax_lines?: { rate?: RawAmount }[] | null
      }[]
    | null
  items?: {
    id: string
    product_id?: string | null
    variant_id?: string | null
    quantity?: RawAmount
    total?: RawAmount
    tax_lines?: { rate?: RawAmount }[] | null
  }[]
  payment_collections?: {
    status?: string | null
    payments?: {
      provider_id?: string | null
      captured_at?: string | Date | null
      amount?: RawAmount
    }[]
  }[]
}

export type RawRegion = {
  id: string
  currency_code: string
  countries: string[]
}

export type RawOffer = {
  id: string
  supplier_id: string
  external_variant_id: string
  variant_id: string | null
}

export type RawVariantLink = {
  supplier_id: string
  external_variant_id: string
  link_id: string
  variant_id: string | null
}

export type RawCostHistory = {
  id: string
  offer_id: string
  new_currency: string
  new_amount_minor: string
  cost_includes_vat: boolean
  created_at: string | Date
}

export type RawCostInput = {
  id: string
  link_id: string | null
  market: Market
  kind: "shipping_cost_minor" | "payment_fee_bp" | "payment_fee_fixed_minor"
  value: string
  entered_at: string | Date
}

export type OrderFilter = {
  store_id: string
  region_ids: string[]
  /** Orders created in `[created_from, created_to)`. */
  created_from: Date
  created_to: Date
}

export type MeasurementSource = {
  /** Every region with its country codes. */
  regions(): Promise<RawRegion[]>
  /** The store exists (a sales channel until `store_profile` is on main). */
  storeExists(store_id: string): Promise<boolean>
  /**
   * Orders of one sales channel and these regions, with lines and payments.
   * Throws `period_too_large` once more than `MAX_ORDER_LINES` lines are read.
   */
  orders(filter: OrderFilter): Promise<RawOrder[]>
  /** Supplier offers mapped to these variants. */
  offers(variant_ids: string[]): Promise<RawOffer[]>
  /** Supplier variant links of these variants (gives the link of an offer). */
  variantLinks(variant_ids: string[]): Promise<RawVariantLink[]>
  /** Every cost change of these offers. */
  costHistory(offer_ids: string[]): Promise<RawCostHistory[]>
  /** Shipping inputs of these links and payment fee inputs (link null). */
  costInputs(link_ids: string[]): Promise<RawCostInput[]>
  /** `commerce_analytics.entriesAsOf` for one kind and store. */
  entriesAsOf(
    kind: EntryKind,
    store_id: string,
    at: Date
  ): Promise<MeasurementEntryRow[]>
  refundsCheckedUntil(store_id: string): Promise<string | null>
  refundsForLines(order_line_ids: string[]): Promise<MeasurementEntryRow[]>
  /**
   * Finance ledger `chargeback` entries of these orders of the store, with
   * the corrections of those orders (commerce-operations.md 4.7.1).
   */
  chargebackEntries(
    store_id: string,
    order_ids: string[]
  ): Promise<LedgerEntry[]>
}
