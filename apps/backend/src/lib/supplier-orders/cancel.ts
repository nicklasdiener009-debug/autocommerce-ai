import {
  KEY_VERSION,
  PRODUCER,
  supplierCostEntry,
  type EntryInput,
  type ProducerSupplierOrder,
} from "../finance"
import type { SupplierOrderStatus } from "../order-ops/states"

/**
 * Supplier-order cancel path (B111-01, gap C-c of B109-01), pure part.
 *
 * - Before purchase (draft, awaiting_approval, blocked_by_policy) nothing
 *   was bought: the order is cancelled locally, the connector is not called
 *   and no money moves.
 * - A live purchase (accepted, processing, with no parcel recorded) goes to
 *   `cancellation_requested`, then the connector's cancelOrder decides:
 *   `cancelled` -> supplier order cancelled (+ ledger), `refused` -> back to
 *   its previous status (cancel declined), `unknown` / failure -> parked in
 *   `cancellation_requested` until a retry gets a definite answer.
 * - In flight (submission_pending, submission_uncertain) is refused: an
 *   uncertain purchase is reconciled first. This includes a
 *   submission_pending order whose attempts all ended not_sent (nothing at
 *   the supplier): the operator waits for the retry/escalation or resets it
 *   (IR-W2-99 L3, accepted as is).
 * - A parked cancel is resumed only by calling cancel again; no sweep
 *   retries it (IR-W2-99 L1). Each parked call reopens the same
 *   `cancellation_conflict` exception: the exception port dedupes by
 *   kind + supplier order + reason while it is open. Anything shipped, delivered,
 *   rejected, cancelled-by-supplier conflicts or manual is not cancellable
 *   here (returns / admin decide).
 */
export const PRE_PURCHASE_CANCELLABLE: readonly SupplierOrderStatus[] = [
  "draft",
  "awaiting_approval",
  "blocked_by_policy",
]
export const LIVE_CANCELLABLE: readonly SupplierOrderStatus[] = [
  "accepted",
  "processing",
]
export const IN_FLIGHT: readonly SupplierOrderStatus[] = [
  "submission_pending",
  "submission_uncertain",
]

export type CancelPlan =
  | { kind: "local" }
  | { kind: "supplier" }
  | {
      kind: "refuse"
      code: "supplier_order_in_flight" | "supplier_order_not_cancellable"
    }

/** What a cancel request does with a supplier order in this status. */
export function cancelPlan(
  status: SupplierOrderStatus,
  shipments: number,
  hasExternalRef: boolean
): CancelPlan {
  if (PRE_PURCHASE_CANCELLABLE.includes(status)) return { kind: "local" }
  if (IN_FLIGHT.includes(status))
    return { kind: "refuse", code: "supplier_order_in_flight" }
  if (LIVE_CANCELLABLE.includes(status) && shipments === 0 && hasExternalRef)
    return { kind: "supplier" }
  return { kind: "refuse", code: "supplier_order_not_cancellable" }
}

export type CancelOutcome = "cancelled" | "refused" | "unknown"

export const supplierCancelRefundKey = (
  store_id: string,
  supplier_order_id: string
) => `${store_id}:supplier_refund:${supplier_order_id}:cancel:${KEY_VERSION}`

/**
 * Ledger entries for a supplier order the supplier cancelled after it was
 * bought: its `supplier_cost` (same key and fields as the accepted-event
 * producer, so it is recorded once whichever runs first; the producer skips
 * a supplier order that is already in cancellation) and a `supplier_refund`.
 * IR-W2-99 M2: the refund is `confirmed` only with the amount the supplier
 * stated (`refunded_minor`, at most the cost; 0 books no refund). Without
 * a stated amount, or with an implausible one (above the cost), it is
 * booked `pending` at the confirmed cost: the expected money back, to be
 * confirmed (ledger `progress`) once the supplier's refund is known, so a
 * cancellation fee or partial refund never shows as confirmed money back.
 * Nothing for a zero or missing confirmed cost. Idempotent per key.
 */
export function cancelLedgerEntries(
  so: ProducerSupplierOrder,
  occurred_at: Date,
  refunded_minor?: number | null
): EntryInput[] {
  const cost = so.confirmed_cost_minor
  if (
    cost === null ||
    cost === undefined ||
    !Number.isSafeInteger(cost) ||
    cost <= 0
  )
    return []
  const built = supplierCostEntry({ ...so, status: "accepted" }, occurred_at)
  if ("skipped" in built) return []
  const stated =
    typeof refunded_minor === "number" &&
    Number.isSafeInteger(refunded_minor) &&
    refunded_minor >= 0 &&
    refunded_minor <= cost
  if (stated && refunded_minor === 0) return [built.entry]
  return [
    built.entry,
    {
      store_id: so.store_id,
      order_id: so.order_id,
      supplier_order_id: so.id,
      kind: "supplier_refund",
      amount_minor: stated ? (refunded_minor as number) : cost,
      currency: so.currency,
      status: stated ? "confirmed" : "pending",
      source: built.entry.source,
      source_ref: `${so.id}:cancel`,
      idempotency_key: supplierCancelRefundKey(so.store_id, so.id),
      occurred_at,
      recorded_by: PRODUCER,
    },
  ]
}
