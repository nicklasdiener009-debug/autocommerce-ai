import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import {
  mapDisputeEvent,
  orderDisputeState,
  planDispute,
  type DisputeFact,
  type OrderRef,
} from "../../lib/disputes/dispute"
import type { EntryInput } from "../../lib/finance/entries"
import type { LedgerEntry } from "../../lib/finance/types"
import { FinanceError } from "../../lib/finance/errors"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../../lib/ops/exception-port"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import { ORDER_ACCESS_MODULE } from "../../modules/order-access"

/**
 * Stripe dispute webhooks (B139-01): `charge.dispute.created|updated|closed`.
 *
 * Idempotent and order-independent: every ledger entry has a per-dispute key,
 * so a replay or a re-ordering changes nothing, and a `closed` event that
 * arrives before `created` still books the chargeback first. A late
 * `created`/`updated` after a closing event opens no work item (the closing
 * marker is a processed-event record `dispute_closed:<id>`). The handler
 * never starts a refund: disputed money is the owner's decision.
 * It throws on infrastructure errors (the webhook answers 5xx and Stripe
 * redelivers; the guard releases its claim).
 */

type Resolver = { resolve: (key: string) => unknown }

export type DisputeDeps = {
  findOrder(d: DisputeFact): Promise<OrderRef | null>
  ledger: {
    record(input: EntryInput): Promise<unknown>
    chargebackEntriesForOrders(f: {
      store_id: string
      order_ids: string[]
    }): Promise<LedgerEntry[]>
  }
  exceptions: ExceptionPort
  closed: {
    isClosed(disputeId: string): Promise<boolean>
    markClosed(disputeId: string): Promise<void>
  }
  now(): Date
  log(
    level: "info" | "warn" | "error",
    event: string,
    fields: Record<string, unknown>
  ): void
}

export type DisputeOutcome =
  | { handled: true; dispute_id: string; order_id: string; entries: number }
  | { handled: false; reason: string; dispute_id?: string }

/**
 * HTTP status the webhook answers for a dispute outcome (IR-W2-152 M1).
 * A live-mode dispute is not booked while live payments are off (B119-10):
 * live charges are not in the ledger either (finance producers skip
 * `stripe_live_mode`). It must not be acked and dropped, so it answers 503:
 * the event claim is released and Stripe keeps redelivering (up to 3 days)
 * until live Stripe is approved and this branch books it. Every other
 * outcome is final for that event and answers 200.
 */
export const disputeHttpStatus = (out: DisputeOutcome): 200 | 503 =>
  !out.handled && out.reason === "livemode" ? 503 : 200

const MARKER_TYPE = "dispute.closed.marker"
const markerId = (id: string) => `dispute_closed:${id}`

export async function handleDisputeEvent(
  event: {
    id?: string
    type?: unknown
    created?: unknown
    livemode?: unknown
    data?: any
  },
  deps: DisputeDeps
): Promise<DisputeOutcome> {
  const mapped = mapDisputeEvent(event)
  if (!mapped.ok) {
    deps.log("warn", "dispute.ignored", {
      event_id: event?.id,
      reason: mapped.reason,
    })
    return { handled: false, reason: mapped.reason }
  }
  const d = mapped.dispute
  if (d.livemode || event.livemode === true) {
    // TEST mode only until the owner approves live Stripe (B119-10 gate).
    deps.log("error", "dispute.live_not_enabled", {
      event_id: event.id,
      dispute_id: d.id,
      reason: "livemode",
    })
    return { handled: false, reason: "livemode", dispute_id: d.id }
  }
  const order = await deps.findOrder(d)
  if (!order) {
    // Not an order of ours (or not linked): nothing to book; loud, never silent.
    deps.log("error", "dispute.order_unknown", {
      event_id: event.id,
      dispute_id: d.id,
      payment_intent: d.payment_intent,
    })
    return { handled: false, reason: "order_unknown", dispute_id: d.id }
  }

  const closedKnown = await deps.closed.isClosed(d.id)
  const eventTime =
    typeof event.created === "number" && event.created > 0
      ? new Date(event.created * 1000).toISOString()
      : deps.now().toISOString()
  const plan = planDispute(d, order, {
    closedKnown,
    now: deps.now(),
    occurred_at: eventTime,
  })

  try {
    for (const e of plan.entries) await deps.ledger.record(e)
  } catch (e) {
    if (e instanceof FinanceError && e.code === "idempotency_conflict") {
      // The dispute changed under the same key (for example a new amount):
      // never overwrite money; the owner reconciles it.
      await deps.exceptions.open({
        kind: "reconciliation_discrepancy",
        severity: "high",
        store_id: order.store_id,
        order_id: order.order_id,
        subject_type: "dispute",
        subject_id: d.id,
        dedupe_key: `dispute:${d.id}:ledger_conflict`,
        reason_code: "dispute_ledger_conflict",
        evidence: {
          dispute_id: d.id,
          amount_minor: d.amount_minor,
          status: d.status,
        },
        responsible_role: "owner",
        recommended_action: "reconcile_dispute_amount",
        retry_eligible: false,
        approval_required: false,
      })
      deps.log("error", "dispute.ledger_conflict", { dispute_id: d.id })
      return { handled: false, reason: "ledger_conflict", dispute_id: d.id }
    }
    throw e
  }

  if (plan.exception) await deps.exceptions.open(plan.exception)
  if (plan.closes) await deps.closed.markClosed(d.id)
  deps.log(d.status === "lost" ? "error" : "warn", "dispute.recorded", {
    event_id: event.id,
    event_type: event.type,
    dispute_id: d.id,
    order_id: order.order_id,
    status: d.status,
    amount_minor: d.amount_minor,
    entries: plan.entries.length,
  })
  return {
    handled: true,
    dispute_id: d.id,
    order_id: order.order_id,
    entries: plan.entries.length,
  }
}

/**
 * Refund guard (B139-01): true when the order has an unrecovered chargeback.
 * Reads the ledger, fails closed (a ledger error propagates, the refund does
 * not run).
 */
export async function orderIsDisputed(
  container: Resolver,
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

type Pg = {
  raw(sql: string, bindings: unknown[]): Promise<{ rows: any[] }>
}

/** The Medusa-backed dependencies (order lookup by PaymentIntent through the payment's stored data). */
export function medusaDisputeDeps(container: Resolver): DisputeDeps {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
    warn(m: string): void
    error(m: string): void
  }
  const orderAccess = container.resolve(ORDER_ACCESS_MODULE) as any
  return {
    async findOrder(d) {
      if (!d.payment_intent) return null
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as unknown as Pg
      const r = await pg.raw(
        `select o."id" as order_id, o."sales_channel_id" as store_id
           from "payment" p
           join "order_payment_collection" opc on opc."payment_collection_id" = p."payment_collection_id" and opc."deleted_at" is null
           join "order" o on o."id" = opc."order_id" and o."deleted_at" is null
          where p."deleted_at" is null and p."data"->>'payment_intent_id' = ?
          limit 2`,
        [d.payment_intent]
      )
      if (r.rows.length !== 1 || !r.rows[0].store_id) return null
      return { order_id: r.rows[0].order_id, store_id: r.rows[0].store_id }
    },
    ledger: container.resolve(FINANCE_LEDGER_MODULE) as any,
    exceptions: container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort,
    closed: {
      async isClosed(id) {
        const rows = await orderAccess.listProcessedStripeEvents({
          id: markerId(id),
        })
        return rows.length > 0
      },
      async markClosed(id) {
        await orderAccess.claimStripeEvent(markerId(id), MARKER_TYPE)
      },
    },
    now: () => new Date(),
    log: (level, event, fields) =>
      logger[level](formatLog("stripe-dispute", event, fields)),
  }
}
