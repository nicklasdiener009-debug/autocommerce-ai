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
  paymentSessionOf,
  planOrder,
  refundPaymentIntent,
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
 *
 * Per store with "refunds checked until" date D:
 * - **New orders** (captured after D, or every order when there is no D):
 *   fee and refunds are read per PaymentIntent.
 * - **Older orders** (captured on or before D): their refunds are found by an
 *   account-wide `refunds.list` of refunds created since the earliest D of
 *   all stores minus `REFUND_SCAN_OVERLAP_DAYS`. D is written only after a
 *   sync, so it is never later than the last successful sync: the scan
 *   always covers every refund created since then. A refund whose
 *   PaymentIntent has no payment session ID of ours is ignored; one that has
 *   ours but maps to no captured order is `refund_unmapped` and holds D of
 *   every dated store (its store is unknown).
 *
 * Fails closed: an order that cannot be read writes nothing and holds D
 * before its capture day; a failed refund scan holds D of every store that
 * has one. Logs carry codes and counts only, never IDs or amounts.
 */

/** The account-wide refund scan starts this many days before the earliest D. */
export const REFUND_SCAN_OVERLAP_DAYS = 2

/**
 * GUESS: an order is created at most this long before its payment is
 * captured. New orders are read from D minus this, then filtered by capture
 * day.
 */
export const CAPTURE_LAG_DAYS = 7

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

/** Fee and refunded sum over the order's distinct PaymentIntents. */
async function orderFacts(stripe: StripeReadPort, payments: RawPayment[]) {
  let fee = 0n
  let refunded = 0n
  try {
    const ids = new Set<string>()
    for (const p of payments) ids.add(await paymentIntentIdOf(stripe, p))
    for (const id of ids) {
      const facts = paymentFacts(
        await stripe.retrievePaymentIntent(id),
        await stripe.listRefunds(id)
      )
      if (!facts.ok) throw new SkipError(facts.code)
      fee += facts.fee
      refunded += facts.refunded
    }
  } catch (e) {
    throw new SkipError(codeOf(e, "stripe_error"))
  }
  return { fee, refunded }
}

type ScanResult = {
  /** Orders captured on or before their store's D, by store. */
  older: Map<string, RawOrder[]>
  /** Refunds of ours (session ID present) that map to no captured order. */
  unmapped: number
}

/**
 * Captured orders behind refunds created since `since`, by store. Only
 * orders captured on or before their store's D are kept: newer ones are read
 * as new orders anyway. Throws when Stripe or Medusa cannot be read.
 */
async function scanRefunds(
  deps: SyncDeps & { stripe: StripeReadPort },
  since: Date,
  dates: Map<string, string | null>
): Promise<ScanResult> {
  const out = new Map<string, RawOrder[]>()
  let unmapped = 0
  const intents = new Set<string>()
  for (const r of await deps.stripe.listRefundsSince(since)) {
    // A refund without a PaymentIntent is not from our Checkout.
    if (r.payment_intent === null || r.payment_intent === undefined) continue
    const pi = refundPaymentIntent(r)
    if (pi) intents.add(pi)
    else unmapped += 1
  }
  const seen = new Set<string>()
  for (const pi of intents) {
    const session = paymentSessionOf(
      await deps.stripe.retrievePaymentIntent(pi)
    )
    if (!session) continue
    const order = await deps.orders.orderForPaymentSession(session)
    const payments = order ? capturedPayments(order) : []
    if (!order || payments.length === 0) {
      // Ours, but no captured order: the mapping cannot be trusted.
      unmapped += 1
      continue
    }
    if (seen.has(order.id)) continue
    const store = order.sales_channel_id ?? ""
    const d = dates.get(store)
    const day = captureDay(payments)
    if (!d || day === null || day > d) continue
    seen.add(order.id)
    out.set(store, [...(out.get(store) ?? []), order])
  }
  return { older: out, unmapped }
}

type StoreTally = { orders: number; written: number; skipped: number }

async function syncStore(
  deps: SyncDeps & { stripe: StripeReadPort },
  store_id: string,
  current: string | null,
  older: RawOrder[] | null,
  unmapped: number,
  now: Date
): Promise<StoreTally> {
  const { stripe, entries, logger } = deps
  const tally: StoreTally = { orders: 0, written: 0, skipped: 0 }
  const from = current
    ? new Date(
        Date.parse(`${current}T00:00:00Z`) - (CAPTURE_LAG_DAYS + 1) * DAY_MS
      )
    : null
  const fresh = (await deps.orders.orders(store_id, from)).filter((o) => {
    if (o?.sales_channel_id !== store_id) return false
    const payments = capturedPayments(o)
    if (payments.length === 0) return false
    const day = captureDay(payments)
    return current === null || day === null || day > current
  })

  const blocked: string[] = []
  const reasons: Partial<Record<SkipCode, number>> = {}
  let hold = false
  const skip = (code: SkipCode, day: string | null) => {
    tally.skipped += 1
    reasons[code] = (reasons[code] ?? 0) + 1
    if (day === null) hold = true
    else blocked.push(day)
  }

  const work = [
    ...fresh.map((order) => ({ order, fees: true })),
    ...(older ?? []).map((order) => ({ order, fees: false })),
  ]
  for (const { order, fees } of work) {
    tally.orders += 1
    const payments = capturedPayments(order)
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
        if (!fees && draft.kind !== "refund_minor") continue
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

  // The refund scan failed: older orders were not checked.
  if (older === null && current !== null) skip("refund_scan_failed", null)
  // A refund of ours that maps to no order may belong to this store.
  if (current !== null) {
    for (let i = 0; i < unmapped; i++) skip("refund_unmapped", null)
  }
  if (tally.skipped > 0) {
    logger.warn(formatLog(SCOPE, "measurement.stripe_blocked", reasons))
  }
  if (hold) return tally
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
  const full = { ...deps, stripe: deps.stripe }
  const stores = await deps.orders.storeIds()
  const dates = new Map<string, string | null>()
  for (const s of stores)
    dates.set(s, await deps.entries.refundsCheckedUntil(s))

  const dated = [...dates.values()].filter((d): d is string => d !== null)
  let older: Map<string, RawOrder[]> | null = new Map()
  let unmapped = 0
  if (dated.length > 0) {
    const earliest = dated.reduce((a, b) => (b < a ? b : a))
    const since = new Date(
      Date.parse(`${earliest}T00:00:00Z`) - REFUND_SCAN_OVERLAP_DAYS * DAY_MS
    )
    try {
      const scan = await scanRefunds(full, since, dates)
      older = scan.older
      unmapped = scan.unmapped
    } catch {
      older = null
      deps.logger.warn(
        formatLog(SCOPE, "refund_scan.failed", { code: "refund_scan_failed" })
      )
    }
  }

  for (const store_id of stores) {
    counts.stores += 1
    try {
      const t = await syncStore(
        full,
        store_id,
        dates.get(store_id) ?? null,
        older === null ? null : (older.get(store_id) ?? []),
        unmapped,
        now
      )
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
