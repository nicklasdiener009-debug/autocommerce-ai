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
  shipments: Pick<CustomerShipment, "status">[]
): CustomerActions {
  const delivered = shipments.some((s) => s.status === "delivered")
  return {
    can_cancel:
      !delivered && (opsStatus === null || CANCELLABLE.has(opsStatus)),
    can_return:
      delivered || opsStatus === "fulfilled" || opsStatus === "completed",
    cancellation_requested: opsStatus === "cancellation_requested",
  }
}

/**
 * Coarse, customer-safe states for the order page (B118-01, contract v1.x
 * additive). Internal ops states, reason codes, risk and supplier data never
 * leave here; a failed refund attempt still reads "pending".
 */
export type CustomerOrderState =
  "active" | "cancellation_requested" | "cancelled"
export type CustomerReturnState =
  "requested" | "accepted" | "rejected" | "completed"
export type CustomerRefundState = "pending" | "refunded"

export function customerOrderState(
  opsStatus: string | null
): CustomerOrderState {
  if (opsStatus === "cancelled") return "cancelled"
  if (opsStatus === "cancellation_requested") return "cancellation_requested"
  return "active"
}

/** Rows are newest first; cancelled returns are ignored. */
export function customerReturnState(
  rows: { status?: string | null }[]
): CustomerReturnState | null {
  for (const r of rows) {
    switch (r.status) {
      case "requested":
      case "under_review":
      case "escalated":
        return "requested"
      case "authorised":
      case "in_transit":
      case "received":
        return "accepted"
      case "rejected":
        return "rejected"
      case "closed":
        return "completed"
    }
  }
  return null
}

export function customerRefundState(
  rows: { status?: string | null }[]
): CustomerRefundState | null {
  if (rows.some((r) => r.status === "succeeded")) return "refunded"
  const open = [
    "requested",
    "awaiting_approval",
    "approved",
    "submitted",
    "failed",
  ]
  return rows.some((r) => open.includes(String(r.status))) ? "pending" : null
}
