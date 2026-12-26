/**
 * What the order status page may offer a customer (AG-016-05): shipments with
 * tracking, and whether a cancel or return request makes sense. Pure, so the
 * rules are unit tested; the backend still decides every request.
 */

/** order_ops states from which a cancellation can start (matches `requestCancel`). */
const CANCELLABLE = new Set([
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "risk_review",
  "awaiting_approval",
  "blocked_by_policy",
])

export type ShipmentRow = {
  carrier_code?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  status?: string | null
  estimated_delivery?: Date | string | null
  delivered_at?: Date | string | null
}

export type CustomerShipment = {
  carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
  status: string
  estimated_delivery: string | null
  delivered_at: string | null
}

export type CustomerActions = {
  can_cancel: boolean
  can_return: boolean
  cancellation_requested: boolean
}

/** https only and no credentials; anything else is dropped. */
function safeHttps(v: unknown): string | null {
  if (typeof v !== "string") return null
  try {
    const u = new URL(v)
    return u.protocol === "https:" && !u.username && !u.password
      ? u.toString()
      : null
  } catch {
    return null
  }
}

const iso = (v: unknown): string | null => {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(String(v))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export function presentShipments(rows: ShipmentRow[]): CustomerShipment[] {
  return rows.map((s) => ({
    carrier: s.carrier_code ?? null,
    tracking_number: s.tracking_number ?? null,
    tracking_url: safeHttps(s.tracking_url),
    status: s.status ?? "pending",
    estimated_delivery: iso(s.estimated_delivery),
    delivered_at: iso(s.delivered_at),
  }))
}

/** `opsStatus` null = no order_ops record yet (a cancel request creates it). */
export function customerActions(
  opsStatus: string | null,
  shipments: Pick<CustomerShipment, "status">[],
  /** Units not yet in a return (null = unknown: do not hide the button). */
  returnableUnits: number | null = null
): CustomerActions {
  const delivered = shipments.some((s) => s.status === "delivered")
  return {
    can_cancel:
      !delivered && (opsStatus === null || CANCELLABLE.has(opsStatus)),
    can_return:
      (delivered || opsStatus === "fulfilled" || opsStatus === "completed") &&
      (returnableUnits === null || returnableUnits > 0),
    cancellation_requested: opsStatus === "cancellation_requested",
  }
}

// ---------------------------------------------------------------------------
// Returns (B168-03): the customer sees where a return stands, no internal ids.
// ---------------------------------------------------------------------------

/** Customer-facing return steps, in order. `rejected` and `cancelled` end the path. */
export const RETURN_STEPS = [
  "in_review",
  "approved",
  "on_the_way",
  "received",
  "completed",
  "rejected",
  "cancelled",
] as const
export type CustomerReturnStep = (typeof RETURN_STEPS)[number]

/** order_ops return statuses (`RETURN_STATUSES`) mapped to what the customer reads. */
const STEP_OF: Record<string, CustomerReturnStep> = {
  requested: "in_review",
  under_review: "in_review",
  escalated: "in_review",
  authorised: "approved",
  in_transit: "on_the_way",
  received: "received",
  closed: "completed",
  rejected: "rejected",
  cancelled: "cancelled",
}

export type ReturnViewRow = {
  status?: string | null
  created_at?: Date | string | null
  received_at?: Date | string | null
  closed_at?: Date | string | null
  refund_request_id?: string | null
}

/** What the customer reads about the money: never an amount or a date. */
export type CustomerRefundState = "none" | "processing" | "refunded"

/** Refund statuses by id; `cancelled` counts as no refund. */
export type RefundStates = Map<string, string>

export type CustomerReturn = {
  step: CustomerReturnStep
  requested_at: string | null
  received_at: string | null
  closed_at: string | null
  refund: CustomerRefundState
}

/** Oldest first; an unknown status reads as "in review" (never as an outcome). */
export function presentReturns(
  rows: ReturnViewRow[],
  refunds: RefundStates = new Map()
): CustomerReturn[] {
  return rows
    .map((r) => ({
      step: STEP_OF[String(r.status)] ?? "in_review",
      requested_at: iso(r.created_at),
      received_at: iso(r.received_at),
      closed_at: iso(r.closed_at),
      refund: refundState(r.refund_request_id, refunds),
    }))
    .sort((a, b) => (a.requested_at ?? "").localeCompare(b.requested_at ?? ""))
}

function refundState(
  id: string | null | undefined,
  refunds: RefundStates
): CustomerRefundState {
  const st = id ? refunds.get(id) : undefined
  if (!st || st === "cancelled") return "none"
  return st === "succeeded" ? "refunded" : "processing"
}
