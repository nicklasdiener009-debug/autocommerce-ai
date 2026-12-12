import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../checkout/constants"
import { toCents } from "../../../modules/stripe-checkout/money"
import { splitOrderFee } from "../rules"
import { amsterdamDay, previousDay } from "./days"
import type {
  EntryDraft,
  PaymentIntentView,
  RawOrder,
  RawPayment,
  RefundView,
  StoredEntry,
} from "./ports"

/**
 * Pure mapping from Stripe objects to `measurement_entry` drafts (AG-008-04,
 * contract 8.1, D-033 (8)). No network, clock, storage or logging.
 */

/** Why an order (or a store) wrote nothing. Logged as a code, never with IDs. */
export const SKIP_CODES = [
  "missing_key",
  "live_key",
  "live_mode",
  "not_eur",
  "not_captured",
  "no_payment_intent",
  "payment_not_succeeded",
  "fee_unavailable",
  "invalid_amount",
  "invalid_order",
  "tax_rate_missing",
  "refund_pending",
  "refund_needs_split",
  "refund_scan_failed",
  "refund_unmapped",
  "stripe_error",
  "storage_error",
  "unknown",
] as const
export type SkipCode = (typeof SKIP_CODES)[number]

const BP = 10000n
const PI_ID = /^pi_[A-Za-z0-9_]+$/
const SESSION_ID = /^payses_[0-9A-Z]{26}$/
const CS_ID = /^cs_(test_)?[A-Za-z0-9]+$/
/** Refund statuses that may still turn into money paid back. */
const OPEN_REFUND = new Set(["pending", "requires_action"])

const isEur = (c: unknown) => String(c ?? "").toLowerCase() === "eur"
const isMinor = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0

/** Our captured Stripe payments of an order (the `isCapturedOrder` rule). */
export function capturedPayments(order: RawOrder): RawPayment[] {
  return (order.payment_collections ?? [])
    .filter((pc) => pc?.status === "completed")
    .flatMap((pc) => pc.payments ?? [])
    .filter(
      (p) => p?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID && !!p?.captured_at
    )
}

/** The Amsterdam day of the order's earliest capture; null when unreadable. */
export function captureDay(payments: RawPayment[]): string | null {
  const times = payments
    .map((p) => new Date(p.captured_at as string | Date).getTime())
    .filter((t) => !Number.isNaN(t))
  return times.length ? amsterdamDay(new Date(Math.min(...times))) : null
}

/**
 * Where the PaymentIntent of a payment is: `payment_intent_id` (stored by
 * `authorizePayment`), else the Checkout Session to read it from.
 */
export function paymentRef(
  data: Record<string, unknown> | null | undefined
): { payment_intent: string } | { checkout_session: string } | null {
  const pi = data?.payment_intent_id
  if (typeof pi === "string" && PI_ID.test(pi)) return { payment_intent: pi }
  const cs = data?.checkout_session_id
  if (typeof cs === "string" && CS_ID.test(cs)) return { checkout_session: cs }
  return null
}

/** The PaymentIntent ID a refund belongs to, or null. */
export function refundPaymentIntent(r: RefundView): string | null {
  const pi = r.payment_intent
  const id = typeof pi === "string" ? pi : pi?.id
  return typeof id === "string" && PI_ID.test(id) ? id : null
}

/** The Medusa payment session ID our provider put on the PaymentIntent. */
export function paymentSessionOf(pi: PaymentIntentView): string | null {
  const id = pi.metadata?.session_id
  return typeof id === "string" && SESSION_ID.test(id) ? id : null
}

export type PaymentFacts =
  { ok: true; fee: bigint; refunded: bigint } | { ok: false; code: SkipCode }

/**
 * The fee and the refunded amount of one PaymentIntent, in EUR cents. The fee
 * is the balance transaction `fee` of the latest charge; refunded is the sum
 * of succeeded refunds. Fails closed on a live-mode object, another
 * currency, a missing fee, an open refund or a malformed amount.
 */
export function paymentFacts(
  pi: PaymentIntentView,
  refunds: RefundView[]
): PaymentFacts {
  const charge = pi.latest_charge
  if (
    pi.livemode !== false ||
    (charge && typeof charge === "object" && charge.livemode !== false)
  )
    return { ok: false, code: "live_mode" }
  if (!isEur(pi.currency)) return { ok: false, code: "not_eur" }
  if (pi.status !== "succeeded")
    return { ok: false, code: "payment_not_succeeded" }
  if (!charge || typeof charge !== "object")
    return { ok: false, code: "fee_unavailable" }
  if (!isEur(charge.currency)) return { ok: false, code: "not_eur" }
  const bt = charge.balance_transaction
  if (!bt || typeof bt !== "object")
    return { ok: false, code: "fee_unavailable" }
  if (!isEur(bt.currency)) return { ok: false, code: "not_eur" }
  if (!isMinor(bt.fee)) return { ok: false, code: "invalid_amount" }

  let refunded = 0n
  for (const r of refunds) {
    if (OPEN_REFUND.has(String(r.status)))
      return { ok: false, code: "refund_pending" }
    if (r.status !== "succeeded") continue
    if (!isEur(r.currency)) return { ok: false, code: "not_eur" }
    if (!isMinor(r.amount)) return { ok: false, code: "invalid_amount" }
    refunded += BigInt(r.amount)
  }
  return { ok: true, fee: BigInt(bt.fee), refunded }
}

/** A Medusa line total in cents; null when it is not a non-negative amount. */
export function lineTotalMinor(total: unknown): string | null {
  if (total === undefined || total === null) return null
  try {
    const cents = toCents(total as never)
    return cents >= 0 ? String(cents) : null
  } catch {
    return null
  }
}

function rateNumber(v: unknown): number {
  if (v !== null && typeof v === "object") {
    const o = v as { value?: unknown; numeric?: unknown }
    return rateNumber(o.value ?? o.numeric)
  }
  return typeof v === "number" || typeof v === "string" ? Number(v) : NaN
}

/** The line's charged tax rate in basis points; null without usable tax lines. */
export function vatBp(
  tax_lines: { rate?: unknown }[] | null | undefined
): bigint | null {
  if (!tax_lines || tax_lines.length === 0) return null
  let bp = 0
  for (const t of tax_lines) {
    const rate = rateNumber(t?.rate)
    if (!Number.isFinite(rate) || rate < 0) return null
    bp += Math.round(rate * 100)
  }
  return BigInt(bp)
}

/**
 * A refund without VAT, with `contribution-v1`'s net price rounding
 * (half up): round(gross * 10000 / (10000 + vat_bp)).
 */
export function withoutVat(gross: bigint, vat_bp: bigint): bigint {
  const divisor = BP + vat_bp
  return (2n * gross * BP + divisor) / (2n * divisor)
}

export type OrderPlan = {
  /** Amsterdam day of capture; it bounds `refunds_checked_until`. */
  capture_day: string
  drafts: EntryDraft[]
  /** Set when the order's refunds are not all written. */
  blocked: SkipCode | null
}

/**
 * Entries for one order from its Stripe facts: the fee split over the lines
 * by value (`splitOrderFee` with `fee_bp = 0`, `fee_fixed = fee`), and on a
 * single-line order the refunded amount without VAT. A refund on an order
 * with several lines, or above the single line's total (shipping included),
 * writes no refund and blocks with `refund_needs_split`.
 *
 * @throws nothing; an unusable order returns `{ ok: false }`.
 */
export function planOrder(
  order: RawOrder,
  store_id: string,
  capture_day: string,
  facts: { fee: bigint; refunded: bigint }
): { ok: true; plan: OrderPlan } | { ok: false; code: SkipCode } {
  const lines = order.items ?? []
  if (lines.length === 0) return { ok: false, code: "invalid_order" }
  const totals: string[] = []
  for (const line of lines) {
    const t = lineTotalMinor(line?.total)
    if (!line?.id || t === null) return { ok: false, code: "invalid_order" }
    totals.push(t)
  }
  const base = { store_id, order_id: order.id }
  const shares = splitOrderFee("0", "0", String(facts.fee), totals)
  const drafts: EntryDraft[] = lines.map((line, i) => ({
    ...base,
    kind: "payment_fee_minor",
    order_line_id: line.id,
    value: shares[i],
  }))

  if (lines.length > 1) {
    return {
      ok: true,
      plan: {
        capture_day,
        drafts,
        blocked: facts.refunded > 0n ? "refund_needs_split" : null,
      },
    }
  }
  // A refund above the line's total includes shipping (or is not the line's
  // alone). Shipping refunds are their own entries (order-contribution-v2,
  // 4.7.2): booking the whole amount on the line would count the shipping
  // part twice (IR-W2-86 M1). Write no refund; the order-refunds route
  // records the split.
  if (facts.refunded > BigInt(totals[0])) {
    return {
      ok: true,
      plan: { capture_day, drafts, blocked: "refund_needs_split" },
    }
  }
  let refund = 0n
  if (facts.refunded > 0n) {
    const vat = vatBp(lines[0].tax_lines)
    if (vat === null) return { ok: false, code: "tax_rate_missing" }
    refund = withoutVat(facts.refunded, vat)
  }
  drafts.push({
    ...base,
    kind: "refund_minor",
    order_line_id: lines[0].id,
    value: String(refund),
  })
  return { ok: true, plan: { capture_day, drafts, blocked: null } }
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The newest value of a line that counts for the store: entries of that
 * store or without a store (as the report reads them); ties by ID.
 */
export function newestValue(
  rows: StoredEntry[],
  store_id: string
): string | null {
  let best: StoredEntry | null = null
  for (const r of rows) {
    if (r.store_id !== null && r.store_id !== store_id) continue
    const t = r.entered_at.getTime()
    const bt = best?.entered_at.getTime() ?? -Infinity
    if (!best || t > bt || (t === bt && cmp(r.id, best.id) > 0)) best = r
  }
  return best?.value ?? null
}

/**
 * True when a draft must be written: its value differs from the newest one.
 * A refund of 0 with no entry yet is not written (no entry already means 0
 * once refunds are checked).
 */
export function needsWrite(draft: EntryDraft, newest: string | null): boolean {
  if (newest === null)
    return !(draft.kind === "refund_minor" && draft.value === "0")
  return newest !== draft.value
}

/**
 * `refunds_checked_until` after a sync: the day before the sync day, held
 * before the capture day of every order whose refunds are not all written.
 */
export function checkedUntil(sync_day: string, blocked_days: string[]): string {
  let day = previousDay(sync_day)
  for (const d of blocked_days) {
    const before = previousDay(d)
    if (before < day) day = before
  }
  return day
}
