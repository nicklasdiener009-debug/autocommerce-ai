import { z } from "@medusajs/framework/zod"
import { PostPurchaseError } from "./errors"

/**
 * Commercial return policy (commerce-operations.md 4.8; brief AG-009-03
 * item 2). Pure.
 *
 * LEGAL RIGHTS ARE NOT DECIDED BY CODE. This policy describes the shop's
 * commercial promise only (for example a 30-day return window). Statutory
 * rights, such as the EU right of withdrawal, can give a customer more than
 * the policy; the code therefore never rejects a return on its own. A return
 * outside the policy is recommended for human review, and only an admin
 * user rejects. The policy and its texts need owner or adviser approval
 * before production (contract 4.8).
 */
export const RETURN_REASON_CODES = [
  "changed_mind",
  "damaged",
  "defective",
  "wrong_item",
  "not_as_described",
  "late_delivery",
  "other",
] as const
export type ReturnReasonCode = (typeof RETURN_REASON_CODES)[number]

export const returnPolicySchema = z.strictObject({
  /** Days after delivery the shop accepts a return commercially. */
  window_days: z.number().int().min(0).max(365),
  /** Reasons accepted under the commercial policy. */
  accepted_reasons: z.array(z.enum(RETURN_REASON_CODES)).min(1),
  /** Whether the goods must go back to the supplier (dropshipping). */
  supplier_return_required: z.boolean(),
  /** What the supplier needs before it accepts a return. */
  supplier_requirements: z.strictObject({
    rma_required: z.boolean(),
    ship_to_supplier: z.boolean(),
    photo_evidence: z.boolean(),
  }),
})
export type ReturnPolicy = z.infer<typeof returnPolicySchema>

export const DEFAULT_RETURN_POLICY: ReturnPolicy = {
  window_days: 14,
  accepted_reasons: [...RETURN_REASON_CODES],
  supplier_return_required: true,
  supplier_requirements: {
    rma_required: true,
    ship_to_supplier: true,
    photo_evidence: false,
  },
}

/** Policies keyed `<store_id>:<market>` (market lower-case), with `*` as a wildcard for either part. */
export type ReturnPolicyTable = Record<string, ReturnPolicy>

const keySchema = z.string().regex(/^([A-Za-z0-9_-]{1,128}|\*):([a-z]{2}|\*)$/)
export const returnPolicyTableSchema = z.record(keySchema, returnPolicySchema)

/**
 * Reads `POST_PURCHASE_RETURN_POLICIES` (JSON object of policies). An
 * invalid value is refused loudly instead of falling back silently.
 */
export function returnPoliciesFromEnv(
  env: Record<string, string | undefined> = process.env
): ReturnPolicyTable {
  const raw = env.POST_PURCHASE_RETURN_POLICIES
  if (raw === undefined || raw.trim() === "") return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new PostPurchaseError(
      "return_policy_invalid",
      409,
      "POST_PURCHASE_RETURN_POLICIES is not valid JSON"
    )
  }
  const r = returnPolicyTableSchema.safeParse(parsed)
  if (!r.success)
    throw new PostPurchaseError(
      "return_policy_invalid",
      409,
      "POST_PURCHASE_RETURN_POLICIES does not match the policy schema"
    )
  return r.data
}

/** Most specific policy: store+market, store, market, global, then the default. */
export function resolveReturnPolicy(
  table: ReturnPolicyTable,
  store_id: string,
  market: string | null
): { policy: ReturnPolicy; source: string } {
  const m = market ? market.toLowerCase() : null
  const keys = [
    ...(m ? [`${store_id}:${m}`] : []),
    `${store_id}:*`,
    ...(m ? [`*:${m}`] : []),
    "*:*",
  ]
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(table, k))
      return { policy: table[k], source: k }
  }
  return { policy: DEFAULT_RETURN_POLICY, source: "default" }
}

export type ReturnEvaluation = {
  within_policy: boolean
  /** Why the return is outside the commercial policy (empty when within). */
  reasons: ("outside_window" | "delivery_unknown" | "reason_not_accepted")[]
  /** Never "reject": code does not decide legal rights. */
  recommendation: "authorise" | "review"
  legal_rights: "not_decided_by_code"
  supplier_return_required: boolean
}

/** Buyer-market calendar (contract 8.1 uses the same zone for analytics days). */
export const RETURN_WINDOW_TZ = "Europe/Amsterdam"

/** Local calendar date parts of an instant in a zone. */
function localParts(at: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
  const o: Record<string, number> = {}
  for (const p of f.formatToParts(at)) o[p.type] = Number(p.value)
  return o as Record<
    "year" | "month" | "day" | "hour" | "minute" | "second",
    number
  >
}

/**
 * Last instant (exclusive end) of the window: the window runs through the
 * end of the local calendar day `days` after the delivery day, so a day with
 * 23 or 25 hours (DST) or a late-evening delivery never shortens it. Returns
 * the first instant of the next local day, found without a date library.
 */
export function returnWindowEnd(
  delivered_at: Date,
  days: number,
  tz: string = RETURN_WINDOW_TZ
): Date {
  const d = localParts(delivered_at, tz)
  // Target local midnight (day d + days + 1) as a UTC wall-clock guess, then
  // correct by the zone offset at that instant (two passes cover DST edges).
  const wall = Date.UTC(d.year, d.month - 1, d.day + days + 1, 0, 0, 0)
  let guess = wall
  for (let i = 0; i < 3; i++) {
    const l = localParts(new Date(guess), tz)
    const shown = Date.UTC(
      l.year,
      l.month - 1,
      l.day,
      l.hour,
      l.minute,
      l.second
    )
    guess += wall - shown
  }
  // Never shorter than days x 24 h: a spring-forward day inside the window must not
  // take an hour away from the buyer (IR-254 M1).
  return new Date(Math.max(guess, delivered_at.getTime() + days * 86_400_000))
}

export function evaluateReturn(
  policy: ReturnPolicy,
  facts: {
    delivered_at: Date | null
    now: Date
    reason_code: ReturnReasonCode
    /** IANA zone of the buyer market; default Europe/Amsterdam. */
    timezone?: string
  }
): ReturnEvaluation {
  const reasons: ReturnEvaluation["reasons"] = []
  if (!facts.delivered_at) reasons.push("delivery_unknown")
  else if (
    facts.now.getTime() >=
    returnWindowEnd(
      facts.delivered_at,
      policy.window_days,
      facts.timezone
    ).getTime()
  )
    reasons.push("outside_window")
  if (!policy.accepted_reasons.includes(facts.reason_code))
    reasons.push("reason_not_accepted")
  return {
    within_policy: reasons.length === 0,
    reasons,
    recommendation: reasons.length === 0 ? "authorise" : "review",
    legal_rights: "not_decided_by_code",
    supplier_return_required: policy.supplier_return_required,
  }
}

// ----- return quantities and the refund cap of a return (B119-08) ----------------

/** Return statuses whose lines still count as returned (or about to be). */
export const LIVE_RETURN_STATUSES = [
  "requested",
  "under_review",
  "authorised",
  "escalated",
  "in_transit",
  "received",
  "closed",
] as const

type QtyLine = { order_line_id: string; quantity: number }
export type ValuedLine = QtyLine & {
  /** The line's total as the customer paid it (VAT and discounts included). */
  total_minor: number | null
}

const sumQty = (returns: readonly (readonly QtyLine[])[]) => {
  const m = new Map<string, number>()
  for (const r of returns)
    for (const l of r)
      m.set(l.order_line_id, (m.get(l.order_line_id) ?? 0) + l.quantity)
  return m
}

/**
 * B119-08 D2: a line cannot be returned more often than it was ordered,
 * counting every live return of the order. Throws 409
 * `quantity_exceeds_returnable` with the returnable quantity per line.
 */
export function assertReturnable(
  ordered: readonly QtyLine[],
  earlier: readonly (readonly QtyLine[])[],
  lines: readonly QtyLine[]
): void {
  const done = sumQty(earlier)
  for (const l of lines) {
    const o = ordered.find((x) => x.order_line_id === l.order_line_id)
    const left = Math.max(
      (o?.quantity ?? 0) - (done.get(l.order_line_id) ?? 0),
      0
    )
    if (l.quantity > left)
      throw new PostPurchaseError(
        "quantity_exceeds_returnable",
        409,
        "a returned quantity is more than is left to return on the line",
        { order_line_id: l.order_line_id, returnable: left }
      )
  }
}

/**
 * B119-08 D1: the most a refund linked to a return may be. Lines: the
 * returned share of each line's paid total; a line's value for n units is
 * round_half_up(total * n / quantity), and a return gets value(earlier +
 * this) - value(earlier), so successive returns of one line add up to its
 * total exactly. Shipping (the standard delivery the customer paid,
 * `shipping_total_minor`) is added once, by the return that completes the
 * withdrawal of every unit of the order (EU withdrawal: standard delivery
 * is refunded on a full withdrawal; a partial return refunds no shipping).
 * "Every unit" counts only returns already refunded plus this one, so
 * shipping waits until the goods of every return are back (IR-W2-109 M1),
 * plus units the supplier cancelled and the customer was refunded for
 * (B125-07).
 * Unreadable totals answer 409 `return_value_unreadable` (fail closed).
 */
export function returnRefundCap(input: {
  ordered: readonly ValuedLine[]
  shipping_total_minor: number | null
  /**
   * The order's other returns that already have a linked refund (goods
   * back and refunded; IR-W2-109). Not pending returns: those can still be
   * rejected or cancelled.
   */
  earlier: readonly (readonly QtyLine[])[]
  lines: readonly QtyLine[]
  /**
   * Committed refunds of the order other than this one (any reason,
   * goodwill included). Shipping refunds across the order never exceed the
   * shipping paid: refunds are attributed to lines first, and whatever
   * they took beyond the order's line totals counts as shipping already
   * refunded (coordinator rule on IR-W2-109 L3). The service always passes it.
   */
  other_refunds_minor?: number
  /**
   * Units of the order that the supplier cancelled (never delivered), from
   * supplierCancelledQuantities (B165-06 reader, bounded by ordered minus
   * units still delivered) and passed by the service only when the order has
   * a committed `order_cancelled` refund (B125-07, coordinator rule on
   * IR-W2-111 L3'). They count as already back and refunded: they are in the
   * line base (a return of them adds nothing to lines_minor) and towards the
   * full withdrawal that earns the shipping (withdrawalComplete). The
   * shipping stays capped by the shipping paid and the order room above.
   */
  cancelled?: readonly QtyLine[]
}): { lines_minor: number; shipping_minor: number; max_minor: number } {
  const unreadable = () =>
    new PostPurchaseError(
      "return_value_unreadable",
      409,
      "the order's line or shipping totals could not be read"
    )
  const settled = [
    ...input.earlier,
    ...(input.cancelled?.length ? [input.cancelled] : []),
  ]
  const done = sumQty(settled)
  const value = (l: ValuedLine, n: number) => {
    if (
      l.total_minor === null ||
      !Number.isSafeInteger(l.total_minor) ||
      l.total_minor < 0 ||
      !(l.quantity > 0)
    )
      throw unreadable()
    return Math.floor((l.total_minor * n * 2 + l.quantity) / (2 * l.quantity))
  }
  let lines_minor = 0
  for (const r of input.lines) {
    const o = input.ordered.find((x) => x.order_line_id === r.order_line_id)
    if (!o) throw unreadable()
    const before = Math.min(done.get(r.order_line_id) ?? 0, o.quantity)
    const after = Math.min(before + r.quantity, o.quantity)
    lines_minor += value(o, after) - value(o, before)
  }
  const complete = withdrawalComplete(
    input.ordered,
    [...input.earlier, input.lines],
    input.cancelled ?? []
  )
  let shipping_minor = 0
  if (complete) {
    const s = input.shipping_total_minor
    if (s === null || !Number.isSafeInteger(s) || s < 0) throw unreadable()
    shipping_minor = s
    const other = input.other_refunds_minor
    if (other !== undefined) {
      if (!Number.isSafeInteger(other) || other < 0) throw unreadable()
      let order_total = s
      for (const o of input.ordered) order_total += value(o, o.quantity)
      // Room left in the order once earlier refunds and this return's lines
      // are taken; shipping gets at most that.
      shipping_minor = Math.min(
        s,
        Math.max(order_total - other - lines_minor, 0)
      )
    }
  }
  return {
    lines_minor,
    shipping_minor,
    max_minor: lines_minor + shipping_minor,
  }
}

// ----- supplier-cancelled lines (B165-06) -----------------------------------------

/**
 * B165-06: true when every unit of the order is back (in `returned`) or was
 * cancelled by the supplier (in `cancelled`, never delivered). Coordinator
 * decision 12 Dec: supplier-cancelled lines count as returned for the
 * shipping refund, so a withdrawal of every delivered unit refunds the
 * standard shipping. Cancelled units are clamped to the ordered quantity.
 */
export function withdrawalComplete(
  ordered: readonly QtyLine[],
  returned: readonly (readonly QtyLine[])[],
  cancelled: readonly QtyLine[]
): boolean {
  const back = sumQty(returned)
  const gone = sumQty([cancelled])
  return ordered.every(
    (o) =>
      (back.get(o.order_line_id) ?? 0) +
        Math.min(gone.get(o.order_line_id) ?? 0, o.quantity) >=
      o.quantity
  )
}

/** Supplier-order statuses that never deliver the goods and are not cancelled. */
const NOT_DELIVERING = ["cancelled", "rejected"] as const

/**
 * B165-06: units per order line the supplier cancelled and that no supplier
 * order still delivers. Input: the order's line quantities and every item of
 * every supplier order of the customer order, with its supplier order's
 * status. Per line: max(0, min(units on `cancelled` supplier orders, ordered
 * - units on supplier orders that still deliver)). The ordered bound matters
 * when a line is re-sourced more than once (IR-W2-191 M1: two cancelled and
 * one delivered supplier order of the same 3 units = 0 cancelled, not 3).
 * A parked `cancellation_requested` still delivers as far as we know, so it
 * covers units and does not count; `rejected` neither counts nor covers
 * (conservative: no shipping refund on it). Lines with 0 are left out.
 */
export function supplierCancelledQuantities(
  ordered: readonly QtyLine[],
  items: readonly { order_line_id: string; quantity: number; status: string }[]
): QtyLine[] {
  const cancelled = new Map<string, number>()
  const live = new Map<string, number>()
  for (const i of items) {
    if (!(Number.isSafeInteger(i.quantity) && i.quantity > 0)) continue
    const m =
      i.status === "cancelled"
        ? cancelled
        : (NOT_DELIVERING as readonly string[]).includes(i.status)
          ? null
          : live
    if (m) m.set(i.order_line_id, (m.get(i.order_line_id) ?? 0) + i.quantity)
  }
  const out: QtyLine[] = []
  for (const o of ordered) {
    const q = Math.min(
      cancelled.get(o.order_line_id) ?? 0,
      o.quantity - (live.get(o.order_line_id) ?? 0)
    )
    if (q > 0) out.push({ order_line_id: o.order_line_id, quantity: q })
  }
  return out
}
