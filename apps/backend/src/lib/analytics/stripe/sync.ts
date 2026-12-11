import { formatLog } from "../../log"
import { amsterdamDay, DAY_MS } from "./days"
import {
  capturedPayments,
  captureDay,
  checkedUntil,
  needsWrite,
  newestValue,
  paymentFacts,
  paymentRef,
  planOrder,
  type SkipCode,
} from "./map"
import type {
  EntryStore,
  LogPort,
  OrderSource,
  RawOrder,
  RawPayment,
  StripeReadPort,
} from "./ports"

/**
 * Stripe measurement sync (AG-008-04, D-033 (8)): reads fees and refunds of
 * our captured payments from Stripe, read-only and in TEST mode, and appends
 * `measurement_entry` rows. Idempotent: a value equal to the newest entry is
 * not written again; a changed value is a new row (append-only correction).
 * Fails closed: an order that cannot be read writes nothing and holds
 * `refunds_checked_until` before its capture day. Logs carry codes and
 * counts only, never IDs or amounts.
 */

/**
 * GUESS: refunds on orders captured this many days before the store's
 * current `refunds_checked_until` are still looked for. Older orders are
 * not read again.
 */
export const REFUND_LOOKBACK_DAYS = 180

export type SyncDeps = {
  /** null when no Stripe key is configured. */
  stripe: StripeReadPort | null
  orders: OrderSource
  entries: EntryStore
  logger: LogPort
}

export type SyncCounts = {
  stores: number
  orders: number
  written: number
  skipped: number
  stores_failed: number
}

export type SyncResult =
  { status: "no_key" } | { status: "done"; counts: SyncCounts }

const SCOPE = "measurement-stripe"

class SkipError extends Error {
  constructor(readonly code: SkipCode) {
    super(code)
  }
}

function codeOf(e: unknown, fallback: SkipCode): SkipCode {
  return e instanceof SkipError ? e.code : fallback
}

async function paymentIntentIdOf(
  stripe: StripeReadPort,
  payment: RawPayment
): Promise<string> {
  const ref = paymentRef(payment.data)
  if (!ref) throw new SkipError("no_payment_intent")
  if ("payment_intent" in ref) return ref.payment_intent
  const session = await stripe.retrieveCheckoutSession(ref.checkout_session)
  if (session.livemode !== false) throw new SkipError("live_mode")
  const pi = session.payment_intent
  const id = typeof pi === "string" ? pi : pi?.id
  if (!id) throw new SkipError("no_payment_intent")
  return id
}

/** Fee and refunded sum over the order's captured payments. */
async function orderFacts(stripe: StripeReadPort, payments: RawPayment[]) {
  let fee = 0n
  let refunded = 0n
  for (const p of payments) {
    let facts
    try {
      const id = await paymentIntentIdOf(stripe, p)
      facts = paymentFacts(
        await stripe.retrievePaymentIntent(id),
        await stripe.listRefunds(id)
      )
    } catch (e) {
      throw new SkipError(codeOf(e, "stripe_error"))
    }
    if (!facts.ok) throw new SkipError(facts.code)
    fee += facts.fee
    refunded += facts.refunded
  }
  return { fee, refunded }
}

type StoreTally = { orders: number; written: number; skipped: number }

async function syncStore(
  deps: SyncDeps & { stripe: StripeReadPort },
  store_id: string,
  now: Date
): Promise<StoreTally> {
  const { stripe, entries, logger } = deps
  const tally: StoreTally = { orders: 0, written: 0, skipped: 0 }
  const current = await entries.refundsCheckedUntil(store_id)
  const from = current
    ? new Date(
        Date.parse(`${current}T00:00:00Z`) - (REFUND_LOOKBACK_DAYS + 1) * DAY_MS
      )
    : null
  const orders = (await deps.orders.orders(store_id, from)).filter(
    (o: RawOrder) => o?.sales_channel_id === store_id
  )

  const blocked: string[] = []
  let hold = false
  const skip = (code: SkipCode, day: string | null) => {
    tally.skipped += 1
    if (day === null) hold = true
    else blocked.push(day)
    logger.warn(formatLog(SCOPE, "order.skipped", { code }))
  }

  for (const order of orders) {
    const payments = capturedPayments(order)
    if (payments.length === 0) continue
    tally.orders += 1
    const day = captureDay(payments)
    if (day === null) {
      skip("not_captured", null)
      continue
    }
    if (String(order.currency_code ?? "").toLowerCase() !== "eur") {
      skip("not_eur", day)
      continue
    }
    let facts
    try {
      facts = await orderFacts(stripe, payments)
    } catch (e) {
      skip(codeOf(e, "stripe_error"), day)
      continue
    }
    const planned = planOrder(order, store_id, day, facts)
    if (!planned.ok) {
      skip(planned.code, day)
      continue
    }
    const { plan } = planned
    try {
      for (const draft of plan.drafts) {
        const rows = await entries.newestForLine(
          draft.kind,
          draft.order_line_id,
          now
        )
        if (!needsWrite(draft, newestValue(rows, store_id))) continue
        await entries.addEntry(draft)
        tally.written += 1
      }
    } catch {
      skip("storage_error", day)
      continue
    }
    if (plan.blocked) skip(plan.blocked, day)
  }

  if (hold) {
    logger.warn(
      formatLog(SCOPE, "checked_until.held", { code: "not_captured" })
    )
    return tally
  }
  if (current === null && tally.orders === 0) return tally
  const until = checkedUntil(amsterdamDay(now), blocked)
  if (until !== current) {
    await entries.addEntry({
      kind: "refunds_checked_until",
      store_id,
      value: until,
    })
    tally.written += 1
  }
  return tally
}

/**
 * One sync over every store. A failing store (storage or order read error)
 * is logged and skipped without moving its `refunds_checked_until`.
 */
export async function syncStripeMeasurement(
  deps: SyncDeps,
  now: Date
): Promise<SyncResult> {
  if (!deps.stripe) {
    deps.logger.info(formatLog(SCOPE, "sync.skipped", { code: "missing_key" }))
    return { status: "no_key" }
  }
  const counts: SyncCounts = {
    stores: 0,
    orders: 0,
    written: 0,
    skipped: 0,
    stores_failed: 0,
  }
  const stripe = deps.stripe
  for (const store_id of await deps.orders.storeIds()) {
    counts.stores += 1
    try {
      const t = await syncStore({ ...deps, stripe }, store_id, now)
      counts.orders += t.orders
      counts.written += t.written
      counts.skipped += t.skipped
    } catch {
      counts.stores_failed += 1
      deps.logger.warn(formatLog(SCOPE, "store.failed", { code: "unknown" }))
    }
  }
  deps.logger.info(formatLog(SCOPE, "sync.done", counts))
  return { status: "done", counts }
}
