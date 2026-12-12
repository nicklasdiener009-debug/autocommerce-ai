import type { Market } from "../validation/types"

/**
 * Shared measurement types (product-lifecycle.md section 8.1, D-033).
 * Amounts are integer minor units as decimal strings, never floats.
 * Times are ISO strings. Wave 1 tasks import only from this file and each
 * folder's `index.ts`.
 */

export type { Market }

export const MEASUREMENT_RULES_VERSION = "measurement-v1"
/**
 * v2 (commerce-operations.md 4.7.2, PROPOSED): v1 plus customer-paid
 * shipping without VAT, after shipping refunds, split over the order's lines.
 */
export const ORDER_CONTRIBUTION_FORMULA_ID = "order-contribution-v2"

/** Calendar days are counted in this zone; order date = capture time. */
export const MEASUREMENT_TIME_ZONE = "Europe/Amsterdam"

/** GUESS thresholds approved as defaults in D-033 (6). */
export const SMALL_NUMBER_RULES = {
  /** Paid orders needed before a percentage, range or verdict is shown. */
  min_settled_orders: 30,
  /** Days after capture before an order counts as settled. */
  settle_days: 30,
  /** Fixed review interval in days. */
  review_interval_days: 28,
} as const

export const MEASUREMENT_LABELS = [
  "actual",
  "estimated",
  "incomplete",
  "delayed",
] as const
export type MeasurementLabel = (typeof MEASUREMENT_LABELS)[number]

/** Kinds of `measurement_entry`; append-only, a correction is a new row. */
export const ENTRY_KINDS = [
  "supplier_cost_minor",
  "shipping_cost_minor",
  "payment_fee_minor",
  "refund_minor",
  "refunds_checked_until",
] as const
export type EntryKind = (typeof ENTRY_KINDS)[number]

/** Why a value is `null`. A missing value is never reported as 0. */
export const MISSING_REASONS = [
  "refunds_not_checked",
  "supplier_cost_missing",
  "cost_includes_vat",
  "cost_not_eur",
  "shipping_cost_missing",
  "payment_fee_missing",
  "tax_rate_missing",
  "customer_paid_shipping",
  "invalid_line",
] as const
export type MissingReason = (typeof MISSING_REASONS)[number]

/** One captured order line, as read from Medusa when a report runs. */
export type OrderLineInput = {
  order_id: string
  line_id: string
  product_id: string
  variant_id: string
  store_id: string
  market: Market
  /** Payment capture time; the order date. */
  captured_at: string
  quantity: number
  /** Line total after discounts, including VAT. */
  total: string
  currency: "eur"
  /** Charged tax rate in basis points; null when the order has none. */
  vat_bp: string | null
}

/** Inputs valid on the order date, looked up from the append-only tables. */
export type OrderLineCosts = {
  /** Unit cost excluding VAT; null with a reason when unusable. */
  unit_cost: string | null
  unit_cost_reason: MissingReason | null
  unit_cost_label: MeasurementLabel
  /** Entered shipping cost per unit. */
  unit_shipping: string | null
  /** `actual` for an entered carrier invoice, `estimated` for an assumed cost. */
  unit_shipping_label: MeasurementLabel
  /** Payment fee rule for the market; null when none is entered. */
  fee_bp: string | null
  fee_fixed: string | null
  /** `actual` for an entered payment fee, `estimated` for an assumed rule. */
  fee_label: MeasurementLabel
}

/** Refund state for one order line. */
export type RefundState =
  { status: "checked"; amount_excl_vat: string } | { status: "unknown" }

/** The contribution of one order line under `order-contribution-v1`. */
export type OrderLineResult = {
  line_id: string
  product_id: string
  quantity: number
  revenue: string
  fee_share: string | null
  refunds: string | null
  /**
   * order-contribution-v2 only: the line's share of customer-paid shipping
   * without VAT, after shipping refunds; null when unreadable.
   */
  shipping_revenue?: string | null
  /** null when any input is missing; never 0 for "unknown". */
  contribution: string | null
  label: MeasurementLabel
  reasons: MissingReason[]
}

/** One product's numbers for a store, market and period. */
export type ProductMeasurement = {
  product_id: string
  store_id: string
  market: Market
  paid_orders: number
  settled_orders: number
  units: number
  revenue: string
  /** Sum over complete lines only; null when no line is complete. */
  contribution_complete_lines: string | null
  complete_lines: number
  total_lines: number
  /** Present only when every line is complete. */
  contribution_total: string | null
  /** Exact 95 % Poisson range of settled orders; null below `min_settled_orders`. */
  settled_orders_range: { low: number; high: number } | null
  /**
   * `loss_per_sale` from one complete line with a negative contribution;
   * otherwise `review` from `min_settled_orders`, else `not_enough_data`.
   */
  verdict: "not_enough_data" | "review" | "loss_per_sale"
  label: MeasurementLabel
  reasons: MissingReason[]
  not_included: readonly string[]
  test_data: boolean
}
