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
  | "refund_review"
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
  /**
   * IR-263: a partial refund that covers some lines of this supplier order,
   * or whose lines cannot be told from the refund records. Held for a
   * person (an ops exception is opened), never bought silently.
   */
  refund_review_open?: boolean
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
  if (input.refund_review_open) out.push("refund_review")
  if (input.risk_review_open) out.push("risk_review")
  if (input.cancellation_open) out.push("cancellation_requested")
  return out
}

// ----- IR-263: which lines a succeeded refund covers ---------------------------------

export type SettledRefund = {
  amount_minor: number
  reason_code: string
  /** Lines of the return the refund belongs to; null when it has no return. */
  return_lines: { order_line_id: string; quantity: number }[] | null
}

export type RefundCoverage = {
  /**
   * clear: no line of this supplier order is refunded, buy it.
   * settled: every line of it is refunded in full (or the whole payment is), never buy it.
   * review: some lines are refunded, or a refund cannot be placed on lines: hold for a person.
   */
  verdict: "clear" | "settled" | "review"
  refunded_minor: number
  covered_lines: string[]
  unclear_lines: string[]
}

const safeQty = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null

/**
 * IR-263 (lead decision): a supplier purchase is blocked only for lines a
 * succeeded refund covers in full. Goodwill refunds never cover a line;
 * shipping and other partial refunds never block lines they cannot pay for.
 * A refund linked to a return covers the returned units. A refund with no
 * line link (not goodwill) could cover any line whose remaining value it
 * reaches, so such a line is unclear. Anything the records cannot decide
 * (unknown line total, unknown line, malformed refund) is review, never
 * clear: fail closed to a visible state. Pure.
 */
export function refundCoverage(input: {
  /** Captured in the order currency; null when unreadable. */
  captured_minor: number | null
  refunds: SettledRefund[]
  supplier_lines: { order_line_id: string; quantity: number }[]
  order_lines: {
    order_line_id: string
    quantity: number
    total_minor?: number | null
  }[]
}): RefundCoverage {
  let refunded = 0
  let unattributed = 0
  let malformed = false
  const returned = new Map<string, number>()
  for (const r of input.refunds) {
    const amount = r?.amount_minor
    if (
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount < 0
    ) {
      malformed = true
      continue
    }
    refunded += amount
    if (r.reason_code === "goodwill") continue
    if (r.return_lines === null || r.return_lines === undefined) {
      unattributed += amount
      continue
    }
    if (!Array.isArray(r.return_lines)) {
      malformed = true
      continue
    }
    for (const l of r.return_lines) {
      const q = safeQty(l?.quantity)
      if (typeof l?.order_line_id !== "string" || q === null) {
        malformed = true
        continue
      }
      returned.set(l.order_line_id, (returned.get(l.order_line_id) ?? 0) + q)
    }
  }
  if (!Number.isSafeInteger(refunded) || !Number.isSafeInteger(unattributed))
    malformed = true
  const lines = [...new Set(input.supplier_lines.map((l) => l.order_line_id))]
  const base = {
    refunded_minor: refunded,
    covered_lines: [],
    unclear_lines: [],
  }
  if (input.refunds.length === 0) return { verdict: "clear", ...base }
  const captured = input.captured_minor
  if (
    !malformed &&
    typeof captured === "number" &&
    Number.isSafeInteger(captured) &&
    refunded >= captured
  )
    return { verdict: "settled", ...base, covered_lines: lines }
  if (malformed || typeof captured !== "number")
    return { verdict: "review", ...base, unclear_lines: lines }
  const covered: string[] = []
  const unclear: string[] = []
  for (const id of lines) {
    const line = input.order_lines.find((l) => l.order_line_id === id)
    const qty = safeQty(line?.quantity)
    const back = returned.get(id) ?? 0
    if (!line || qty === null) {
      if (back > 0 || unattributed > 0) unclear.push(id)
      continue
    }
    if (back >= qty) {
      covered.push(id)
      continue
    }
    // Some units returned and refunded: this order would buy them anyway.
    if (back > 0) {
      unclear.push(id)
      continue
    }
    if (unattributed === 0) continue
    const total = line.total_minor
    if (
      typeof total !== "number" ||
      !Number.isSafeInteger(total) ||
      total < 0
    ) {
      unclear.push(id)
      continue
    }
    if (unattributed >= total) unclear.push(id)
  }
  if (unclear.length > 0)
    return {
      verdict: "review",
      ...base,
      covered_lines: covered,
      unclear_lines: unclear,
    }
  if (covered.length > 0 && covered.length === lines.length)
    return { verdict: "settled", ...base, covered_lines: covered }
  if (covered.length > 0)
    return { verdict: "review", ...base, covered_lines: covered }
  return { verdict: "clear", ...base }
}
