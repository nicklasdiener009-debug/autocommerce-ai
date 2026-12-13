import type { OpenExceptionInput } from "../ops/exception-port"
import { netOfBig } from "../finance/entries"
import type { EntryInput } from "../finance/entries"
import type { LedgerEntry } from "../finance/types"

/**
 * Stripe disputes (chargebacks), pure rules (B139-01). No I/O: the webhook
 * guard and the dispute workflow call these, and every branch is unit tested.
 *
 * Money model (all append-only ledger entries, idempotent per dispute):
 * - dispute opened (`needs_response`, `under_review`): `chargeback` -amount
 *   (Stripe withdraws the funds at creation) and `payment_fee` -fee when the
 *   balance transaction shows one;
 * - closed `won`: `chargeback_reversal` +amount;
 * - closed `lost`: nothing more, the chargeback stands.
 * Inquiries (`warning_*`) move no money.
 * No refund is ever started by a dispute, and the order stays "disputed"
 * (see `orderDisputeState`) while a chargeback is not fully reversed.
 */

export const DISPUTE_EVENT_TYPES = [
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
] as const
export type DisputeEventType = (typeof DISPUTE_EVENT_TYPES)[number]

export const isDisputeEventType = (t: unknown): t is DisputeEventType =>
  typeof t === "string" &&
  (DISPUTE_EVENT_TYPES as readonly string[]).includes(t)

export const DISPUTE_STATUSES = [
  "warning_needs_response",
  "warning_under_review",
  "warning_closed",
  "needs_response",
  "under_review",
  "won",
  "lost",
] as const
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number]

export type DisputeFact = {
  id: string
  payment_intent: string | null
  charge: string | null
  amount_minor: number
  currency: string
  status: DisputeStatus
  reason: string
  /** Evidence deadline (ISO), null when Stripe sent none. */
  due_by: string | null
  evidence_submitted: boolean
  /** Dispute fee in minor units (>= 0), summed from the balance transactions. */
  fee_minor: number
  livemode: boolean
  /** Dispute creation time (ISO). */
  created_at: string
}

export type MapResult =
  { ok: true; dispute: DisputeFact } | { ok: false; reason: string }

const DISPUTE_ID = /^dp_[A-Za-z0-9_]{1,200}$/
const PI_ID = /^pi_[A-Za-z0-9_]{1,250}$/
const CHARGE_ID = /^(ch|py)_[A-Za-z0-9_]{1,250}$/
const REASON = /^[a-z][a-z0-9_]{0,63}$/

const iso = (v: unknown): string | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0
    ? new Date(v * 1000).toISOString()
    : null

/** Maps a verified Stripe `charge.dispute.*` event. Anything unreadable is refused, never guessed. */
export function mapDisputeEvent(event: {
  type?: unknown
  created?: unknown
  data?: { object?: unknown }
}): MapResult {
  if (!isDisputeEventType(event?.type))
    return { ok: false, reason: "unhandled_event_type" }
  const d = event.data?.object as Record<string, any> | undefined
  if (!d || typeof d !== "object" || d.object !== "dispute")
    return { ok: false, reason: "not_a_dispute" }
  if (typeof d.id !== "string" || !DISPUTE_ID.test(d.id))
    return { ok: false, reason: "invalid_dispute_id" }
  if (!Number.isSafeInteger(d.amount) || d.amount <= 0)
    return { ok: false, reason: "invalid_amount" }
  if (typeof d.currency !== "string" || !/^[a-z]{3}$/i.test(d.currency))
    return { ok: false, reason: "invalid_currency" }
  if (!(DISPUTE_STATUSES as readonly string[]).includes(d.status))
    return { ok: false, reason: "unknown_status" }
  const pi =
    typeof d.payment_intent === "string" && PI_ID.test(d.payment_intent)
      ? d.payment_intent
      : null
  const charge =
    typeof d.charge === "string" && CHARGE_ID.test(d.charge) ? d.charge : null
  if (!pi && !charge) return { ok: false, reason: "no_payment_reference" }
  let fee = 0
  for (const bt of Array.isArray(d.balance_transactions)
    ? d.balance_transactions
    : []) {
    // Only the withdrawal carries the dispute fee (a reversal's fee is not assumed).
    if (
      bt &&
      Number.isSafeInteger(bt.amount) &&
      bt.amount < 0 &&
      Number.isSafeInteger(bt.fee) &&
      bt.fee > 0
    )
      fee += bt.fee
  }
  const created =
    iso(d.created) ?? iso((event as { created?: unknown }).created)
  if (!created) return { ok: false, reason: "invalid_created" }
  return {
    ok: true,
    dispute: {
      id: d.id,
      payment_intent: pi,
      charge,
      amount_minor: d.amount,
      currency: d.currency.toLowerCase(),
      status: d.status,
      reason:
        typeof d.reason === "string" && REASON.test(d.reason)
          ? d.reason
          : "general",
      due_by: iso(d.evidence_details?.due_by),
      evidence_submitted: d.evidence_details?.has_evidence === true,
      fee_minor: fee,
      livemode: d.livemode === true,
      created_at: created,
    },
  }
}

export type OrderRef = { order_id: string; store_id: string }

export type DisputePlan = {
  entries: EntryInput[]
  exception: OpenExceptionInput | null
  /** True when this event ends the dispute (won or lost). */
  closes: boolean
}

const key = (id: string, part: string) => `dispute:${id}:${part}`

/**
 * What an event does. `closedKnown`: a closing event of this dispute was
 * already processed (out-of-order delivery): a late `created`/`updated`
 * then writes only the idempotent ledger entries and opens no work item.
 */
export function planDispute(
  d: DisputeFact,
  order: OrderRef,
  ctx: { closedKnown: boolean; now: Date; occurred_at: string }
): DisputePlan {
  const source = d.livemode ? "stripe" : "stripe_test"
  const base = {
    store_id: order.store_id,
    order_id: order.order_id,
    currency: d.currency,
    status: "confirmed" as const,
    source: source as "stripe" | "stripe_test",
    recorded_by: "stripe_dispute",
  }
  const entries: EntryInput[] = []
  const moneyMoved = !d.status.startsWith("warning_")
  if (moneyMoved) {
    entries.push({
      ...base,
      kind: "chargeback",
      amount_minor: -d.amount_minor,
      source_ref: `stripe:dispute:${d.id}`,
      idempotency_key: key(d.id, "chargeback"),
      occurred_at: d.created_at,
    })
    if (d.fee_minor > 0)
      entries.push({
        ...base,
        kind: "payment_fee",
        amount_minor: -d.fee_minor,
        source_ref: `stripe:dispute:${d.id}:fee`,
        idempotency_key: key(d.id, "fee"),
        occurred_at: d.created_at,
      })
  }
  if (d.status === "won")
    entries.push({
      ...base,
      kind: "chargeback_reversal",
      amount_minor: d.amount_minor,
      source_ref: `stripe:dispute:${d.id}:won`,
      idempotency_key: key(d.id, "reversal"),
      occurred_at: ctx.occurred_at,
    })

  const evidence = {
    dispute_id: d.id,
    charge_id: d.charge,
    reason: d.reason,
    status: d.status,
    amount_minor: d.amount_minor,
    currency: d.currency,
    due_by: d.due_by,
    evidence_submitted: d.evidence_submitted,
  }
  const common = {
    store_id: order.store_id,
    order_id: order.order_id,
    subject_type: "dispute",
    subject_id: d.id,
    kind: "risk_review" as const,
    responsible_role: "owner",
    retry_eligible: false,
    approval_required: false,
    evidence,
  }
  let exception: OpenExceptionInput | null = null
  const open =
    d.status === "needs_response" || d.status === "warning_needs_response"
  const due = d.due_by ? Date.parse(d.due_by) : null
  if (d.status === "lost") {
    exception = {
      ...common,
      severity: "high",
      dedupe_key: key(d.id, "lost"),
      reason_code: "dispute_lost",
      recommended_action: "review_dispute_loss",
    }
  } else if (
    open &&
    !ctx.closedKnown &&
    (due === null || due > ctx.now.getTime())
  ) {
    exception = {
      ...common,
      severity: d.status === "needs_response" ? "high" : "medium",
      dedupe_key: key(d.id, "response"),
      reason_code:
        d.status === "needs_response"
          ? "dispute_needs_response"
          : "dispute_inquiry_open",
      recommended_action: "submit_dispute_evidence",
    }
  }
  return {
    entries,
    exception,
    closes: d.status === "won" || d.status === "lost",
  }
}

export type OrderDisputeState = {
  disputed: boolean
  /** Unrecovered chargeback money (positive minor units; 0 when none). */
  outstanding_minor: bigint
}

/**
 * Whether an order has an unrecovered chargeback, from its ledger entries
 * (chargeback, chargeback_reversal and corrections of them). Open and lost
 * disputes block refunds (the money is already taken back); a won dispute
 * (reversal) does not. Only confirmed entries count; an unconfirmed
 * chargeback entry blocks as well (fail closed).
 */
export function orderDisputeState(
  entries: readonly LedgerEntry[]
): OrderDisputeState {
  let net = 0n
  for (const e of entries) {
    if (e.kind !== "chargeback" && e.kind !== "chargeback_reversal") continue
    if (e.kind === "chargeback" && e.status !== "confirmed") {
      net -= 1n // unknown size: block
      continue
    }
    if (e.status !== "confirmed") continue
    net += netOfBig(e, entries)
  }
  return { disputed: net < 0n, outstanding_minor: net < 0n ? -net : 0n }
}
