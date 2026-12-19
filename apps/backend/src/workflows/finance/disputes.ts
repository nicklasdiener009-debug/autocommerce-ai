import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { KEY_VERSION, type EntryInput } from "../../lib/finance"
import { netOfBig } from "../../lib/finance/entries"
import type { LedgerEntry } from "../../lib/finance/types"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { formatLog } from "../../lib/log"
import type { OpenExceptionInput } from "../../lib/ops/exception-port"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import type { MappedDispute } from "../../modules/stripe-checkout/webhook"
import { resolveExceptionPort } from "../supplier-orders/steps"

/**
 * Stripe disputes in the finance ledger (B157-02, money audit G1).
 *
 * Medusa holds no chargeback data, so the ledger is the record
 * (commerce-operations.md 4.7.1). Per dispute id at most one `chargeback`
 * entry (money out, when Stripe has withdrawn the amount) and one
 * `chargeback_reversal` (money back: funds_reinstated, or closed as won).
 * Both are idempotent on `<store>:<kind>:<dispute id>:v1` and carry the
 * dispute id as source_ref, so created, funds_withdrawn, funds_reinstated and
 * closed, replayed or re-ordered, never book twice. Every event that implies
 * a reversal also books the chargeback with the same content, so the pair
 * stays whole when an earlier event never arrived. If Stripe changed the
 * disputed amount between events, the first entry stands (never
 * overwritten) and a finance exception is opened (IR-W2-173 L1).
 *
 * Nothing here refunds or contacts anyone: a new dispute opens a high
 * `payment_uncertain` exception for finance to answer in the Stripe
 * dashboard (opened on created, or on funds_withdrawn if created was
 * missed). Evidence holds ids, codes and amounts only, no personal data.
 */

export const DISPUTE_RECORDED_BY = "ac_stripe_dispute_webhook"
export const DISPUTE_REASON = "stripe_dispute_opened"
export const DISPUTE_CONFLICT_REASON = "stripe_dispute_amount_conflict"

export const chargebackKey = (store_id: string, dispute_id: string) =>
  `${store_id}:chargeback:${dispute_id}:${KEY_VERSION}`
export const chargebackReversalKey = (store_id: string, dispute_id: string) =>
  `${store_id}:chargeback_reversal:${dispute_id}:${KEY_VERSION}`

type Dispute = Extract<MappedDispute, { action: "dispute" }>

export type DisputeOrder = { order_id: string; store_id: string }

/** The ledger entries a dispute event implies (pure). */
export function disputeEntries(d: Dispute, o: DisputeOrder): EntryInput[] {
  if (!d.funds_withdrawn) return []
  const base = {
    store_id: o.store_id,
    order_id: o.order_id,
    currency: d.currency,
    status: "confirmed" as const,
    source: "stripe_test" as const,
    source_ref: d.dispute_id,
    recorded_by: DISPUTE_RECORDED_BY,
  }
  const out: EntryInput[] = [
    {
      ...base,
      kind: "chargeback",
      amount_minor: -d.amount_minor,
      idempotency_key: chargebackKey(o.store_id, d.dispute_id),
      // the dispute's own creation time, so a closed event that books a
      // missed chargeback writes exactly what the created event would have
      occurred_at: d.dispute_created_at,
    },
  ]
  if (d.funds_reinstated) {
    out.push({
      ...base,
      kind: "chargeback_reversal",
      amount_minor: d.amount_minor,
      idempotency_key: chargebackReversalKey(o.store_id, d.dispute_id),
      occurred_at: d.event_created_at,
    })
  }
  return out
}

/** The exception a new dispute opens (pure). */
export function disputeException(
  d: Dispute,
  o: DisputeOrder,
  ledger_entry_id: string | null
): OpenExceptionInput {
  return {
    kind: "payment_uncertain",
    severity: "high",
    store_id: o.store_id,
    order_id: o.order_id,
    subject_type: "stripe_dispute",
    subject_id: d.dispute_id,
    dedupe_key: `${DISPUTE_REASON}:${d.dispute_id}`,
    reason_code: DISPUTE_REASON,
    evidence: {
      dispute_id: d.dispute_id,
      payment_intent_id: d.payment_intent_id,
      charge_id: d.charge_id,
      dispute_status: d.status,
      dispute_reason: d.reason,
      amount_minor: d.amount_minor,
      currency: d.currency,
      funds_withdrawn: d.funds_withdrawn,
      ledger_entry_id,
    },
    responsible_role: "finance",
    recommended_action: "answer_dispute_in_stripe",
    retry_eligible: false,
    approval_required: false,
  }
}

type Resolver = { resolve: (key: string, opts?: any) => unknown }
type Logger = {
  info(m: string): void
  warn(m: string): void
  error(m: string): void
}
type Pg = { raw(sql: string, b: unknown[]): Promise<{ rows?: any[] }> }
type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }
type Ledger = {
  record(
    input: EntryInput
  ): Promise<{ entry: { id: string }; created: boolean }>
}

/**
 * The order of a Stripe payment intent: our provider's payment whose data
 * holds the intent id (written by authorizePayment), its collection, the
 * order linked to it. Null when there is no unique match.
 */
export async function findDisputeOrder(
  container: Resolver,
  payment_intent_id: string
): Promise<DisputeOrder | null> {
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as Pg
  const res = await pg.raw(
    `select "payment_collection_id" from "payment" where "data"->>'payment_intent_id' = ? and "provider_id" = ? and "deleted_at" is null limit 2`,
    [payment_intent_id, STRIPE_CHECKOUT_PROVIDER_ID]
  )
  const rows = res?.rows ?? []
  if (rows.length !== 1) return null
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data: links } = await query.graph({
    entity: "order_payment_collection",
    fields: ["order_id"],
    filters: { payment_collection_id: rows[0].payment_collection_id },
  })
  const order_id = links[0]?.order_id
  if (typeof order_id !== "string" || links.length !== 1) return null
  const { data: orders } = await query.graph({
    entity: "order",
    fields: ["id", "sales_channel_id"],
    filters: { id: order_id },
  })
  const store_id = orders[0]?.sales_channel_id
  if (typeof store_id !== "string" || !store_id) return null
  return { order_id, store_id }
}

export type DisputeOutcome =
  | {
      status: "recorded"
      order_id: string
      created: string[]
      existing: string[]
      conflicts: string[]
      exception: { id: string; created: boolean } | null
    }
  | { status: "orphaned" }

/**
 * Books one verified dispute event. Throws when the ledger cannot be written
 * (the webhook answers 500 and Stripe retries; replays are idempotent). A
 * dispute for a payment intent we do not know is `orphaned`: logged, not
 * retried. An amount conflict keeps the first entry and opens a finance
 * exception instead of failing (a 500 would make Stripe retry forever). A
 * failed exception open is logged, never thrown, because the money is
 * already booked and the exception dedupes on a later replay.
 */
export async function recordStripeDispute(
  container: Resolver,
  d: Dispute
): Promise<DisputeOutcome> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const log = (
    level: keyof Logger,
    event: string,
    fields: Record<string, unknown>
  ) => logger[level](formatLog("finance_ledger", event, fields))
  const ids = {
    dispute_id: d.dispute_id,
    event_type: d.event_type,
    dispute_status: d.status,
  }

  const order = await findDisputeOrder(container, d.payment_intent_id)
  if (!order) {
    // real money out in the Stripe account that we cannot place: error
    // level so the alert pipeline sees it (IR-W2-173 L2)
    log("error", "dispute.orphaned", ids)
    return { status: "orphaned" }
  }

  const ledger = container.resolve(FINANCE_LEDGER_MODULE) as Ledger
  const created: string[] = []
  const existing: string[] = []
  let chargebackId: string | null = null
  const conflicts: string[] = []
  for (const e of disputeEntries(d, order)) {
    try {
      const r = await ledger.record(e)
      ;(r.created ? created : existing).push(e.idempotency_key)
      if (e.kind === "chargeback") chargebackId = r.entry.id
    } catch (err) {
      if ((err as { code?: string })?.code !== "idempotency_conflict") throw err
      // Same dispute, other amount than the stored entry: keep the first
      // entry, never retry forever, tell finance.
      conflicts.push(e.idempotency_key)
      log("error", "dispute.amount_conflict", {
        ...ids,
        key: e.idempotency_key,
      })
    }
  }

  const port = resolveExceptionPort(container as any)
  const open = async (input: OpenExceptionInput) => {
    if (!port) {
      log("warn", "dispute.exception_failed", { ...ids, code: "no_port" })
      return null
    }
    try {
      return await port.open(input)
    } catch (err) {
      log("warn", "dispute.exception_failed", {
        ...ids,
        code: String((err as { code?: unknown })?.code ?? "unknown"),
      })
      return null
    }
  }
  if (conflicts.length > 0) {
    await open({
      ...disputeException(d, order, chargebackId),
      dedupe_key: `${DISPUTE_CONFLICT_REASON}:${d.dispute_id}`,
      reason_code: DISPUTE_CONFLICT_REASON,
      recommended_action: "check_dispute_amount_in_stripe",
    })
  }

  // created, or funds_withdrawn when the created event was missed (the
  // exception dedupes per dispute id)
  const exception =
    d.event_type === "charge.dispute.created" ||
    d.event_type === "charge.dispute.funds_withdrawn"
      ? await open(disputeException(d, order, chargebackId))
      : null

  log("info", "dispute.recorded", {
    ...ids,
    order_id: order.order_id,
    created: created.length,
    existing: existing.length,
    conflicts: conflicts.length,
  })
  return {
    status: "recorded",
    order_id: order.order_id,
    created,
    existing,
    conflicts,
    exception,
  }
}

export type OrderDisputeState = {
  disputed: boolean
  /** Unrecovered chargeback money (positive minor units; 0 when none). */
  outstanding_minor: bigint
}

/**
 * B139-01 refund guard (ported onto the B157-02 ledger by B163-04): whether
 * an order has an unrecovered chargeback, from its ledger entries
 * (chargeback, chargeback_reversal and corrections of them). A chargeback
 * that is not reversed blocks refunds (Stripe already took the money back);
 * a reversal (won, or funds reinstated) unblocks. Only confirmed entries
 * count; an unconfirmed chargeback entry blocks as well (fail closed).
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

/** Reads the order's chargebacks; a ledger error propagates (the refund does not run). */
export async function orderIsDisputed(
  container: { resolve(key: string): unknown },
  store_id: string,
  order_id: string
): Promise<boolean> {
  const ledger = container.resolve(FINANCE_LEDGER_MODULE) as {
    chargebackEntriesForOrders(f: {
      store_id: string
      order_ids: string[]
    }): Promise<LedgerEntry[]>
  }
  const entries = await ledger.chargebackEntriesForOrders({
    store_id,
    order_ids: [order_id],
  })
  return orderDisputeState(entries).disputed
}
