/**
 * The post-purchase precondition for a supplier submission (brief AG-009-03
 * item 5): never buy from a supplier for an order that is cancelled or that
 * has a refund in progress. Pure; the lead wires it into the supplier order
 * submission step together with `hasPendingRefund` of the post_purchase
 * module.
 */
export type SupplierGateReason =
  | "order_cancelled"
  | "order_status_unknown"
  | "refund_pending"
  | "refund_settled"
  | "risk_review"
  | "cancellation_requested"

export function supplierSubmissionBlockers(input: {
  /** Medusa order status ("pending", "completed", "canceled", ...); null when unread. */
  order_status: string | null | undefined
  order_canceled_at?: unknown
  has_pending_refund: boolean
  /**
   * B185-03: a refund of ours succeeded. Medusa never records it, so the
   * supplier flow's captured-minus-refunded check cannot see it; money
   * already went back to the customer, so a person decides.
   */
  has_settled_refund?: boolean
  /** The order is held in order_ops `risk_review` (an admin has not released it). */
  risk_review_open?: boolean
  /**
   * order_ops is `cancellation_requested` (a customer asked to cancel; the
   * request parks supplier submission until an admin decides, contract
   * section 9 self-service) or `cancelled` (an admin approved the
   * cancellation, which never cancels the Medusa order itself).
   */
  cancellation_open?: boolean
}): SupplierGateReason[] {
  const out: SupplierGateReason[] = []
  const status = input.order_status
  if (typeof status !== "string" || status === "") {
    out.push("order_status_unknown")
  } else if (
    status === "canceled" ||
    status === "cancelled" ||
    (input.order_canceled_at !== null && input.order_canceled_at !== undefined)
  ) {
    out.push("order_cancelled")
  }
  if (input.has_pending_refund) out.push("refund_pending")
  if (input.has_settled_refund) out.push("refund_settled")
  if (input.risk_review_open) out.push("risk_review")
  if (input.cancellation_open) out.push("cancellation_requested")
  return out
}
