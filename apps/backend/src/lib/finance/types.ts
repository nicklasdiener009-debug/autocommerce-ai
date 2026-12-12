/**
 * Finance ledger vocabulary (commerce-operations.md 4.7, frozen v1).
 * Medusa stays the truth for customer money (D-041); the ledger holds
 * supplier-side money, fees, chargebacks, corrections and references to
 * Medusa customer-money facts. This is not an accounting system.
 */
export const ENTRY_KINDS = [
  "customer_capture_ref",
  "customer_refund_ref",
  "payment_fee",
  "supplier_cost",
  "supplier_shipping",
  "supplier_refund",
  "chargeback",
  // AG-008-06: a won dispute (money back in); see commerce-operations.md 4.7.1.
  "chargeback_reversal",
  "adjustment",
  "correction",
] as const
export type EntryKind = (typeof ENTRY_KINDS)[number]

/** Kinds an entry can be counted as; a correction counts as its target's kind. */
export type BaseKind = Exclude<EntryKind, "correction">

export const ENTRY_STATUSES = ["estimated", "pending", "confirmed"] as const
export type EntryStatus = (typeof ENTRY_STATUSES)[number]

export const ENTRY_SOURCES = [
  "medusa",
  "stripe",
  "supplier",
  "admin",
  "simulation",
  "stripe_test",
] as const
export type EntrySource = (typeof ENTRY_SOURCES)[number]

/** Kinds an admin may write through the admin route (brief AG-009-02 item 5). */
export const ADMIN_ENTRY_KINDS = ["adjustment", "correction"] as const

/** One stored ledger entry, as the pure rules see it. */
export type LedgerEntry = {
  id: string
  store_id: string
  order_id: string | null
  supplier_order_id: string | null
  refund_request_id: string | null
  kind: EntryKind
  /** Signed minor units: money in positive, money out negative. */
  amount_minor: number
  currency: string
  status: EntryStatus
  source: EntrySource
  source_ref: string
  idempotency_key: string
  corrects_entry_id: string | null
  occurred_at: Date
  recorded_at: Date
  recorded_by: string
}

/**
 * Medusa customer-money facts for one order, read in the app container
 * (workflow) and passed in. Amounts are minor units of `currency`.
 * `null` facts = Medusa has no readable payment data for the order.
 */
export type MedusaPaymentFacts = {
  order_id: string
  currency: string
  captured_minor: number
  refunds: { refund_id: string; amount_minor: number }[]
}

/**
 * One succeeded refund made through the post-purchase Stripe TEST method
 * (AG-009-03), read from `post_purchase.refund_request` in the app
 * container. Medusa holds no refund record for these (the method calls
 * Stripe directly), so recon-v1 matches their ledger references against
 * this source instead of Medusa (AG-009-08). `source_ref` is the ledger
 * reference the refund books: `stripe_test:<re_...>`.
 */
export type ProviderRefundFact = {
  refund_request_id: string
  source_ref: string
  currency: string
  amount_minor: number
}

/** An accepted supplier order a confirmed cost must exist for (from AG-009-01 later). */
export type AcceptedSupplierOrder = {
  supplier_order_id: string
  currency: string
}

export const RECON_RULE_VERSION = "recon-v1"

export const DISCREPANCY_CODES = [
  "medusa_facts_missing",
  "customer_currency_mismatch",
  "capture_ref_mismatch",
  "refunds_exceed_captures",
  "refund_ref_missing",
  "refund_ref_mismatch",
  "refund_ref_unmatched",
  "supplier_cost_missing",
  "supplier_cost_currency_mismatch",
  // AG-008-06: chargebacks take part in recon-v1 (commerce-operations.md 4.7.1).
  "chargebacks_exceed_captures",
  "chargeback_reversal_unmatched",
] as const
export type DiscrepancyCode = (typeof DISCREPANCY_CODES)[number]

export type Discrepancy = {
  order_id: string | null
  code: DiscrepancyCode
  /** What Medusa (the truth) or the rule expects. */
  expected_minor: number | null
  /** What the ledger holds. */
  actual_minor: number | null
  currency: string | null
  /** Stable reference inside the order (refund id, supplier order id, entry id) for dedupe. */
  ref: string
  details: Record<string, string | number | null>
}
