import type { RefundStatus } from "../order-ops/states"
import { PostPurchaseError } from "./errors"

/**
 * Pure refund rules (commerce-operations.md 4.1 "Refund", 4.8, 6.1; brief
 * AG-009-03 items 3 and 4). No I/O.
 */
export const REFUND_REASON_CODES = [
  "customer_return",
  "order_cancelled",
  "not_delivered",
  "damaged",
  "wrong_item",
  "duplicate_charge",
  "goodwill",
  "other",
] as const
export type RefundReasonCode = (typeof REFUND_REASON_CODES)[number]

/**
 * Statuses whose amount is committed against the captured money. `failed`
 * counts (SEC-0915-56): a failed attempt's Stripe refund may still exist, so
 * its amount stays reserved until an admin cancels it after every attempt
 * was looked up at the provider (`cancelRefund` flow), or retries it (the
 * retry excludes its own row).
 */
export const COMMITTED_REFUND_STATUSES: readonly RefundStatus[] = [
  "requested",
  "awaiting_approval",
  "approved",
  "submitted",
  "succeeded",
  "failed",
]

/**
 * Statuses that block a supplier submission (`hasPendingRefund`): money may
 * still go back to the customer. `failed` counts, because an admin can retry
 * it (failed -> approved); only `succeeded` and `cancelled` are settled.
 */
export const PENDING_REFUND_STATUSES: readonly RefundStatus[] = [
  "requested",
  "awaiting_approval",
  "approved",
  "submitted",
  "failed",
]

const safe = (n: number, label: string) => {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new PostPurchaseError(
      "invalid_money",
      400,
      `${label} must be a non-negative safe integer`
    )
  return n
}

/**
 * What can still be refunded: captured minus refunded at the provider (as
 * Medusa records it) minus every committed refund request of ours. Our own
 * Stripe refunds are not written back into Medusa (the payment provider's
 * refundPayment stays disabled), so both are subtracted; if a later
 * integration records ours in Medusa too, this double counts, which only
 * ever refuses more, never pays more.
 */
export function refundCapacity(input: {
  captured_minor: number
  provider_refunded_minor: number
  committed_minor: number
}): number {
  const captured = safe(input.captured_minor, "captured_minor")
  const refunded = safe(
    input.provider_refunded_minor,
    "provider_refunded_minor"
  )
  const committed = safe(input.committed_minor, "committed_minor")
  return Math.max(0, captured - refunded - committed)
}

export function checkRefundAmount(amount_minor: number, capacity: number) {
  if (!Number.isSafeInteger(amount_minor) || amount_minor <= 0)
    throw new PostPurchaseError(
      "invalid_money",
      400,
      "amount_minor must be a positive safe integer"
    )
  if (amount_minor > capacity)
    throw new PostPurchaseError(
      "refund_exceeds_captured",
      409,
      "the amount is more than the captured money not yet refunded",
      { capacity_minor: capacity }
    )
}

/**
 * Outcome codes of an attempt the executor refused before any request to
 * Stripe (StripeRefundRefused): nothing can exist at the provider for it,
 * so it needs no lookup (IR-W2-31 L3).
 */
export const LOCAL_REFUSAL_CODES: readonly string[] = [
  "stripe_not_configured",
  "stripe_key_not_test",
]

/** Provider idempotency key of one submission attempt (new per attempt, contract 4.1). */
export const refundProviderKey = (refund_request_id: string, attempt: number) =>
  `ac-refund:${refund_request_id}:a${attempt}`

/**
 * Governance idempotency key of one authorize call. `seq` is a per-call
 * counter claimed from the refund row before every authorize (SEC-0915-57,
 * as AG-012-02 HIGH-1): a refused or crashed submission leaves `attempt`
 * where it was, so a key of `attempt` alone would replay the stored allow
 * after its reservation was released, skipping pauses, approval expiry and
 * budget. Every call is evaluated afresh.
 */
export const refundGovernanceKey = (
  refund_request_id: string,
  attempt: number,
  seq: number
) => `refund:${refund_request_id}:attempt:${attempt}:g${seq}`

/** Ledger idempotency key: one customer_refund_ref entry per succeeded refund. */
export const refundLedgerKey = (store_id: string, refund_request_id: string) =>
  `${store_id}:customer_refund_ref:${refund_request_id}:v1`

/**
 * Ledger idempotency key of the booking of one attempt's succeeded refund
 * (B167-02). Attempt 1 keeps the original per-request key; a later attempt
 * gets its own, so a retry after Stripe failed a booked refund books again
 * instead of replaying the reversed entry.
 */
export const refundAttemptLedgerKey = (
  store_id: string,
  refund_request_id: string,
  attempt: number
) =>
  attempt <= 1
    ? refundLedgerKey(store_id, refund_request_id)
    : `${store_id}:customer_refund_ref:${refund_request_id}:a${attempt}:v1`

/** Key of the correction that brings a reversed attempt's booking to zero (B167-02). */
export const refundReversalLedgerKey = (
  store_id: string,
  refund_request_id: string,
  attempt: number
) =>
  `${store_id}:customer_refund_ref:${refund_request_id}:a${attempt}:reversal:v1`

/**
 * Ledger labelling of a refund made through the Stripe TEST method. Every
 * refund this package sends is Stripe TEST (the executor refuses other keys)
 * and governed as `simulation`. Its ledger entry carries the Stripe TEST
 * ledger source (contract 13, from AG-009-02c on): source `stripe_test`,
 * reference `stripe_test:<re_...>` (the Stripe refund id).
 */
export const REFUND_LEDGER_SOURCE = "stripe_test" as const
export const refundLedgerSourceRef = (provider_ref: string) =>
  `stripe_test:${provider_ref}`

/**
 * Retry guard (IR-W2-07 M1): what the provider says about one earlier
 * attempt. A failed refund is resubmitted only when every earlier attempt is
 * known to have moved no money: absent, or a refund that ended failed or
 * canceled. Anything else (found and pending or succeeded, or no usable
 * answer) blocks the retry.
 */
export type EarlierAttemptCheck = "clear" | "money_may_have_moved" | "unknown"
export function checkEarlierAttempt(
  lookup: ProviderLookup
): EarlierAttemptCheck {
  if (lookup.kind === "absent") return "clear"
  if (lookup.kind === "unknown") return "unknown"
  return lookup.refund.status === "failed" ||
    lookup.refund.status === "canceled"
    ? "clear"
    : "money_may_have_moved"
}

/** The parameters governance binds an approval to (order, amount, currency, reason). */
export function refundGovernanceParams(r: {
  id: string
  order_id: string
  payment_id: string
  amount_minor: number
  currency: string
  reason_code: string
}) {
  return {
    refund_request_id: r.id,
    order_id: r.order_id,
    payment_id: r.payment_id,
    amount_minor: r.amount_minor,
    currency: r.currency,
    reason_code: r.reason_code,
  }
}

// ----- provider outcomes ----------------------------------------------------------

export const PROVIDER_REFUND_STATUSES = [
  "pending",
  "requires_action",
  "succeeded",
  "failed",
  "canceled",
] as const
export type ProviderRefundStatus = (typeof PROVIDER_REFUND_STATUSES)[number]

export type ProviderRefund = {
  id: string
  status: ProviderRefundStatus
  amount_minor: number
  currency: string
}

/**
 * What the provider said. `rejected` = the provider answered and created no
 * refund (a request error); `unknown` = no usable answer (network, timeout,
 * server error), so a refund may exist.
 */
export type ProviderOutcome =
  | { kind: "refund"; refund: ProviderRefund }
  | { kind: "rejected"; code: string }
  | { kind: "unknown"; code: string }

/** What a lookup by idempotency key said. */
export type ProviderLookup =
  | { kind: "found"; refund: ProviderRefund }
  | { kind: "absent" }
  | { kind: "unknown"; code: string }

export type AttemptState =
  "sent" | "pending" | "uncertain" | "succeeded" | "failed" | "mismatch"

export type Classified = {
  /** The refund request's next status; `submitted` = unchanged. */
  next: "succeeded" | "failed" | "submitted"
  attempt_state: AttemptState
  code: string
}

/**
 * Maps a provider answer to the refund state. `succeeded` only from the
 * provider's own refund object with status `succeeded` and exactly the
 * requested amount and currency (contract 4.1). A refund object in another
 * amount or currency is a `mismatch`: money moved, but not as approved, so
 * the request stays `submitted` for a person.
 */
export function classifyProviderOutcome(
  expected: { amount_minor: number; currency: string },
  outcome: ProviderOutcome
): Classified {
  if (outcome.kind === "rejected")
    return { next: "failed", attempt_state: "failed", code: outcome.code }
  if (outcome.kind === "unknown")
    return { next: "submitted", attempt_state: "uncertain", code: outcome.code }
  const r = outcome.refund
  if (
    r.amount_minor !== expected.amount_minor ||
    r.currency !== expected.currency
  )
    return {
      next: "submitted",
      attempt_state: "mismatch",
      code: "provider_amount_mismatch",
    }
  switch (r.status) {
    case "succeeded":
      return {
        next: "succeeded",
        attempt_state: "succeeded",
        code: "provider_succeeded",
      }
    case "failed":
    case "canceled":
      return {
        next: "failed",
        attempt_state: "failed",
        code: `provider_${r.status}`,
      }
    default:
      return {
        next: "submitted",
        attempt_state: "pending",
        code: `provider_${r.status}`,
      }
  }
}

/** Default wait before a refund the provider does not know may be called failed. */
export const DEFAULT_RECONCILE_SETTLE_MS = 15 * 60 * 1000

/**
 * Shortest allowed wait (outside tests): well above the refund call's worst
 * case (20 s timeout x 3 tries with the Stripe client's retries and backoff,
 * about 70 s; see stripe-checkout/refund.ts REFUND_TIMEOUT_MS).
 */
export const MIN_RECONCILE_SETTLE_MS = 10 * 60 * 1000

/**
 * Maps a lookup to the refund state. A refund the provider does not show is
 * only `failed` (not found) once the settle window after the send has passed,
 * so a request still in flight is never retried under a new key.
 */
export function classifyLookup(
  expected: { amount_minor: number; currency: string },
  lookup: ProviderLookup,
  sent_at: Date,
  now: Date,
  settle_ms: number = DEFAULT_RECONCILE_SETTLE_MS
): Classified | { too_early: true } {
  if (lookup.kind === "found")
    return classifyProviderOutcome(expected, {
      kind: "refund",
      refund: lookup.refund,
    })
  if (lookup.kind === "unknown")
    return { next: "submitted", attempt_state: "uncertain", code: lookup.code }
  if (now.getTime() - sent_at.getTime() < settle_ms) return { too_early: true }
  return {
    next: "failed",
    attempt_state: "failed",
    code: "not_found_at_provider",
  }
}

export function settleMsFromEnv(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.REFUND_RECONCILE_SETTLE_MS
  const n = raw === undefined || raw === "" ? NaN : Number(raw)
  // Never below MIN_RECONCILE_SETTLE_MS outside tests: a shorter window
  // could call a refund that is still in flight (Stripe client retries)
  // "not found" and allow a second submission.
  const min = env.NODE_ENV === "test" ? 0 : MIN_RECONCILE_SETTLE_MS
  return Number.isSafeInteger(n) && n >= min && n <= 7 * 86_400_000
    ? n
    : DEFAULT_RECONCILE_SETTLE_MS
}
