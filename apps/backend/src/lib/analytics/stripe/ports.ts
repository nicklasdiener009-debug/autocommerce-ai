import type { EntryKind } from "../types"

/**
 * Ports of the Stripe measurement sync (AG-008-04). The sync reads Stripe
 * and Medusa through these, so the unit tests run on fakes and no test can
 * reach the real Stripe API.
 */

/** The fields of a Stripe balance transaction the sync reads. */
export type BalanceTransactionView = {
  fee: number
  currency: string
}

/** The fields of a Stripe charge the sync reads. */
export type ChargeView = {
  livemode: boolean
  currency: string
  balance_transaction: string | BalanceTransactionView | null
}

/** A PaymentIntent with `latest_charge.balance_transaction` expanded. */
export type PaymentIntentView = {
  livemode: boolean
  /** Our provider sets `session_id` (the Medusa payment session ID). */
  metadata?: Record<string, string> | null
  currency: string
  status: string
  latest_charge: string | ChargeView | null
}

/** The fields of a Stripe refund the sync reads. */
export type RefundView = {
  payment_intent?: string | { id: string } | null
  amount: number
  currency: string
  status: string | null
}

/** A Checkout Session, read only to find its PaymentIntent. */
export type CheckoutSessionView = {
  livemode: boolean
  payment_intent: string | { id: string } | null
}

/** Read-only Stripe access: every method is a `retrieve` or a `list`. */
export interface StripeReadPort {
  retrievePaymentIntent(id: string): Promise<PaymentIntentView>
  /** Every refund of the PaymentIntent, all pages. */
  listRefunds(payment_intent: string): Promise<RefundView[]>
  /** Every refund of the account created at or after `created_gte`, all pages. */
  listRefundsSince(created_gte: Date): Promise<RefundView[]>
  retrieveCheckoutSession(id: string): Promise<CheckoutSessionView>
}

/** One payment of an order as Medusa's query returns it. */
export type RawPayment = {
  provider_id?: string | null
  captured_at?: string | Date | null
  /** The payment session data our provider stored (see `CheckoutSessionData`). */
  data?: Record<string, unknown> | null
}

/** One order line as Medusa's query returns it. */
export type RawOrderLine = {
  id: string
  total?: unknown
  tax_lines?: { rate?: unknown }[] | null
}

/** An order as Medusa's query returns it; nothing about the customer. */
export type RawOrder = {
  id: string
  sales_channel_id?: string | null
  currency_code?: string | null
  items?: RawOrderLine[] | null
  payment_collections?:
    { status?: string | null; payments?: RawPayment[] | null }[] | null
}

export interface OrderSource {
  /** Every store (sales channel ID until `store_profile` exists). */
  storeIds(): Promise<string[]>
  /** Orders of the store created at or after `created_from` (all when null). */
  orders(store_id: string, created_from: Date | null): Promise<RawOrder[]>
  /** The order paid through this Medusa payment session, or null. */
  orderForPaymentSession(session_id: string): Promise<RawOrder | null>
}

/** A stored entry, as far as the sync compares it. */
export type StoredEntry = {
  id: string
  store_id: string | null
  value: string
  entered_at: Date
}

/** What the sync writes through `commerce_analytics.addEntry`. */
export type EntryDraft = {
  kind: Extract<EntryKind, "payment_fee_minor" | "refund_minor">
  store_id: string
  order_id: string
  order_line_id: string
  value: string
}

export interface EntryStore {
  refundsCheckedUntil(store_id: string): Promise<string | null>
  /** The newest entry of each store (including none) for the line, as of `at`. */
  newestForLine(
    kind: EntryDraft["kind"],
    order_line_id: string,
    at: Date
  ): Promise<StoredEntry[]>
  addEntry(
    entry:
      | EntryDraft
      | { kind: "refunds_checked_until"; store_id: string; value: string }
  ): Promise<void>
}

export interface LogPort {
  info(message: string): void
  warn(message: string): void
}
