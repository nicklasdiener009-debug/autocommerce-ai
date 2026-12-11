import { majorToMinor } from "./medusa-facts"
import type { EntryInput } from "./entries"

/**
 * Ledger producers (commerce-operations.md 4.7, finding F-03), pure part.
 * Turns Medusa payment facts and accepted supplier orders into ledger
 * entries. Every entry carries an idempotency key built from the store and
 * the source object id, so a repeated event, a second trigger for the same
 * payment or a replay records nothing new (the ledger answers
 * `created: false`).
 *
 * - Customer money stays Medusa's (1.1): capture and refund entries are
 *   `*_ref` references with `source: medusa`, one per Medusa capture or
 *   refund. A refund reference's `source_ref` is the Medusa refund id,
 *   because `recon-v1` matches refunds on it.
 * - Mode label: the store runs Stripe in TEST mode only (D-020, the
 *   stripe-checkout guard refuses live keys), so references of a Stripe
 *   payment are recorded by `ac_ledger_producer:TEST`; other providers
 *   (the system provider used in tests) by `ac_ledger_producer:system`.
 * - A supplier cost is recorded only from a confirmed cost; without one
 *   nothing is written and `recon-v1` keeps reporting `supplier_cost_missing`.
 */
export const PRODUCER = "ac_ledger_producer"
export const KEY_VERSION = "v1"

/** Order fields the payment producers read through Query. */
export const PRODUCER_PAYMENT_FIELDS = [
  "id",
  "sales_channel_id",
  "currency_code",
  "payment_collections.payments.id",
  "payment_collections.payments.currency_code",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.captures.id",
  "payment_collections.payments.captures.amount",
  "payment_collections.payments.captures.created_at",
  "payment_collections.payments.refunds.id",
  "payment_collections.payments.refunds.amount",
  "payment_collections.payments.refunds.created_at",
]

type MoneyRow = {
  id?: string | null
  amount?: unknown
  created_at?: Date | string | null
} | null

/** The order shape read with PRODUCER_PAYMENT_FIELDS. */
export type ProducerOrder = {
  id: string
  sales_channel_id?: string | null
  currency_code?: string | null
  payment_collections?: Array<{
    payments?: Array<{
      id?: string | null
      currency_code?: string | null
      provider_id?: string | null
      captures?: MoneyRow[] | null
      refunds?: MoneyRow[] | null
    } | null> | null
  } | null> | null
}

export type SkipReason =
  | "no_store"
  | "missing_id"
  | "invalid_currency"
  | "unconvertible_amount"
  | "no_confirmed_cost"
  | "not_accepted"

export type Skipped = { ref: string; reason: SkipReason }

/** `TEST` for Stripe (TEST mode only, D-020), otherwise `system`. */
export function paymentMode(provider_id: string | null | undefined): string {
  return /stripe/i.test(provider_id ?? "") ? "TEST" : "system"
}

export const captureRefKey = (store_id: string, capture_id: string) =>
  `${store_id}:customer_capture_ref:${capture_id}:${KEY_VERSION}`
export const refundRefKey = (store_id: string, refund_id: string) =>
  `${store_id}:customer_refund_ref:${refund_id}:${KEY_VERSION}`
export const supplierCostKey = (store_id: string, supplier_order_id: string) =>
  `${store_id}:supplier_cost:${supplier_order_id}:${KEY_VERSION}`

const when = (v: Date | string | null | undefined, fallback: Date) =>
  v === null || v === undefined || Number.isNaN(new Date(v).getTime())
    ? fallback
    : new Date(v)

/**
 * One `customer_capture_ref` per Medusa capture and one
 * `customer_refund_ref` per Medusa refund of the order. Rows that cannot be
 * turned into an exact entry are skipped with a reason (reconciliation then
 * reports the difference against Medusa).
 */
export function paymentRefEntries(
  order: ProducerOrder,
  now: Date
): { entries: EntryInput[]; skipped: Skipped[] } {
  const entries: EntryInput[] = []
  const skipped: Skipped[] = []
  const store_id = order.sales_channel_id
  if (!store_id) {
    skipped.push({ ref: order.id, reason: "no_store" })
    return { entries, skipped }
  }
  const payments = (order.payment_collections ?? [])
    .flatMap((c) => c?.payments ?? [])
    .filter((p): p is NonNullable<typeof p> => !!p)
  for (const p of payments) {
    const currency = String(
      p.currency_code ?? order.currency_code ?? ""
    ).toLowerCase()
    const recorded_by = `${PRODUCER}:${paymentMode(p.provider_id)}`
    const rows: [MoneyRow[], "capture" | "refund"][] = [
      [p.captures ?? [], "capture"],
      [p.refunds ?? [], "refund"],
    ]
    for (const [list, what] of rows) {
      for (const r of list) {
        if (!r?.id) {
          skipped.push({ ref: p.id ?? order.id, reason: "missing_id" })
          continue
        }
        if (!/^[a-z]{3}$/.test(currency)) {
          skipped.push({ ref: r.id, reason: "invalid_currency" })
          continue
        }
        const minor = majorToMinor(r.amount, currency)
        if (minor === null || minor === 0) {
          skipped.push({ ref: r.id, reason: "unconvertible_amount" })
          continue
        }
        entries.push({
          store_id,
          order_id: order.id,
          kind:
            what === "capture" ? "customer_capture_ref" : "customer_refund_ref",
          amount_minor: what === "capture" ? minor : -minor,
          currency,
          status: "confirmed",
          source: "medusa",
          source_ref: r.id,
          idempotency_key:
            what === "capture"
              ? captureRefKey(store_id, r.id)
              : refundRefKey(store_id, r.id),
          occurred_at: when(r.created_at, now),
          recorded_by,
        })
      }
    }
  }
  return { entries, skipped }
}

/** Supplier order statuses at or after acceptance (a confirmed cost exists). */
export const COST_BEARING_STATUSES = [
  "accepted",
  "processing",
  "partially_shipped",
  "shipped",
  "delivered",
] as const

/** The supplier order fields the cost producer needs. */
export type ProducerSupplierOrder = {
  id: string
  order_id: string
  store_id: string
  status: string
  connector_kind: string
  currency: string
  confirmed_cost_minor: number | null
}

/**
 * The confirmed `supplier_cost` entry of an accepted supplier order (money
 * out, negative), or a skip reason. `source` is `simulation` for a
 * simulation connector, otherwise `supplier`.
 */
export function supplierCostEntry(
  so: ProducerSupplierOrder,
  occurred_at: Date
): { entry: EntryInput } | { skipped: Skipped } {
  if (!(COST_BEARING_STATUSES as readonly string[]).includes(so.status))
    return { skipped: { ref: so.id, reason: "not_accepted" } }
  const cost = so.confirmed_cost_minor
  if (
    cost === null ||
    cost === undefined ||
    !Number.isSafeInteger(cost) ||
    cost < 0
  )
    return { skipped: { ref: so.id, reason: "no_confirmed_cost" } }
  const source = so.connector_kind === "simulation" ? "simulation" : "supplier"
  return {
    entry: {
      store_id: so.store_id,
      order_id: so.order_id,
      supplier_order_id: so.id,
      kind: "supplier_cost",
      amount_minor: cost === 0 ? 0 : -cost,
      currency: so.currency,
      status: "confirmed",
      source,
      source_ref: so.id,
      idempotency_key: supplierCostKey(so.store_id, so.id),
      occurred_at,
      recorded_by: `${PRODUCER}:${source}`,
    },
  }
}
