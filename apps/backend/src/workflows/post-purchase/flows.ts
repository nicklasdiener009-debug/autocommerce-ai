import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionKind,
  type ExceptionPort,
  type ExceptionSeverity,
} from "../../lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  resolveGovernance,
  type Authorization,
} from "../../lib/ops/governance-port"
import {
  DEFAULT_RISK_RULES,
  assessOrderRisk,
  riskRulesSchema,
  type RiskRules,
} from "../../lib/order-ops/risk"
import {
  REFUND_HELD_CODE,
  REFUND_HELD_MESSAGE,
  shipmentAfterCancelHold,
} from "../../lib/ops/shipment-after-cancel-hold"
import { PostPurchaseError } from "../../lib/post-purchase/errors"
import {
  ORDER_BUSY_CODE,
  OrderBusyError,
  withOrderMoneyLock,
} from "../../lib/order-ops/order-lock"
import {
  LOCAL_REFUSAL_CODES,
  REFUND_LEDGER_SOURCE,
  REVERSED_CODE,
  checkEarlierAttempt,
  classifyProviderOutcome,
  refundGovernanceKey,
  refundGovernanceParams,
  refundLedgerKey,
  refundLedgerSourceRef,
  refundProviderKey,
  settleMsFromEnv,
  type ProviderLookup,
  type ProviderOutcome,
  type ProviderRefund,
  type RefundReasonCode,
} from "../../lib/post-purchase/refunds"
import {
  evaluateReturn,
  resolveReturnPolicy,
  returnPoliciesFromEnv,
  supplierCancelledQuantities,
  type ReturnReasonCode,
} from "../../lib/post-purchase/returns"
import {
  refundCoverage,
  supplierSubmissionBlockers,
} from "../../lib/post-purchase/supplier-gate"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import { ORDER_OPS_MODULE } from "../../modules/order-ops"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"
import {
  AC_REFUND_SUCCEEDED,
  AC_RETURN_STATE_CHANGED,
  emitCustomerEvent,
  returnTemplateFor,
} from "../../modules/notifications/customer-container"
import type PostPurchaseModuleService from "../../modules/post-purchase/service"
import type {
  Actor,
  OutcomeRecord,
  PaymentFacts,
  RefundRow,
  RiskRow,
} from "../../modules/post-purchase/service"
import { StripeRefundRefused } from "../../modules/stripe-checkout/refund"
import type { ProviderRefundFailure } from "../../modules/stripe-checkout/refund-events"
import {
  resolveOrderPayments,
  resolveRefundExecutor,
  resolveRiskFacts,
  type OrderPaymentFacts,
} from "./sources"

/**
 * Post-purchase workflows (commerce-operations.md 4.8, 6.1; brief
 * AG-009-03). They run in the Medusa app container (routes, jobs), which
 * reaches Medusa orders and payments, governance, the exception port, the
 * finance ledger and the Stripe TEST refund method; the post_purchase
 * module cannot (contract 3). Plain async functions, as in
 * workflows/supplier-orders.
 */
type Resolver = { resolve: (key: string) => unknown }

export const postPurchase = (container: Resolver) =>
  container.resolve(POST_PURCHASE_MODULE) as PostPurchaseModuleService

type Logger = { warn(msg: string): void }
const logger = (container: Resolver): Logger | null => {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return null
  }
}
const warn = (
  container: Resolver,
  event: string,
  data: Record<string, unknown>
) => logger(container)?.warn(formatLog("post_purchase", event, data))

// ----- exceptions -----------------------------------------------------------------

function resolveExceptionPort(container: Resolver): ExceptionPort | null {
  try {
    const v = container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort
    return v && typeof v.open === "function" ? v : null
  } catch {
    return null
  }
}

/**
 * Opens one exception through the port. State is the truth: a missing or
 * failing port is logged (kind and subject only) and the record keeps its
 * state, which the admin list shows; it does not undo the business step.
 */
async function openException(
  container: Resolver,
  e: {
    kind: ExceptionKind
    severity: ExceptionSeverity
    store_id: string
    order_id: string
    subject_type: string
    subject_id: string
    dedupe_key: string
    reason_code: string
    evidence: Record<string, unknown>
    recommended_action: string
    /** IR-W2-219 M1: true when a plain retry is safe (default false). */
    retry_eligible?: boolean
  }
): Promise<string | null> {
  const port = resolveExceptionPort(container)
  if (!port) {
    warn(container, "exception.no_port", {
      kind: e.kind,
      subject_id: e.subject_id,
    })
    return null
  }
  try {
    const r = await port.open({
      ...e,
      responsible_role: "operations",
      retry_eligible: e.retry_eligible ?? false,
      approval_required: false,
    })
    return r.id
  } catch {
    warn(container, "exception.open_failed", {
      kind: e.kind,
      subject_id: e.subject_id,
    })
    return null
  }
}

// ----- shared facts ---------------------------------------------------------------

async function orderFacts(
  container: Resolver,
  order_id: string,
  store_id: string
): Promise<OrderPaymentFacts> {
  const facts = await resolveOrderPayments(container).read(order_id)
  // Store isolation: an order of another store answers 404, like a missing one.
  if (!facts || facts.store_id !== store_id)
    throw new PostPurchaseError("order_not_found", 404, "order not found")
  return facts
}

function singlePayment(
  facts: OrderPaymentFacts,
  payment_id?: string
): PaymentFacts {
  const list = payment_id
    ? facts.payments.filter((p) => p.payment_id === payment_id)
    : facts.payments
  if (list.length === 0)
    throw new PostPurchaseError(
      "payment_not_captured",
      409,
      "the order has no captured payment to refund"
    )
  if (list.length > 1)
    throw new PostPurchaseError(
      "multiple_payments_unsupported",
      409,
      "orders with more than one captured payment are refunded manually"
    )
  return list[0]
}

// ----- refunds --------------------------------------------------------------------

/**
 * B165-06: units per order line the supplier cancelled (and no live supplier
 * order covers). The one reader of this rule (B170-09 merged B125-07 into it):
 * the module counts them only when the order has a committed
 * `order_cancelled` refund (B125-07). No supplier-order module registered =
 * none (the shipping refund then waits for every unit to be returned, the
 * safe direction; logged). A read error refuses the refund rather than
 * guessing (IR-W2-219 M1): it opens one `refund_failed` exception per order
 * and return (dedupe key), retry-eligible, and answers 503
 * `supplier_orders_unreadable`. Nothing is persisted before the read, so a
 * retry once the read recovers refunds exactly once.
 */
async function supplierCancelledLines(
  container: Resolver,
  input: { order_id: string; store_id: string; return_request_id: string },
  ordered: readonly { order_line_id: string; quantity: number }[]
): Promise<{ order_line_id: string; quantity: number }[]> {
  let so: {
    listOrderLineStatuses(
      o: string,
      s: string
    ): Promise<{ order_line_id: string; quantity: number; status: string }[]>
  }
  try {
    so = container.resolve(SUPPLIER_ORDER_MODULE) as typeof so
  } catch {
    warn(container, "supplier_order_module_missing", {
      order_id: input.order_id,
    })
    return []
  }
  let rows: Awaited<ReturnType<typeof so.listOrderLineStatuses>>
  try {
    rows = await so.listOrderLineStatuses(input.order_id, input.store_id)
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? "unknown").slice(
      0,
      64
    )
    warn(container, "supplier_orders_unreadable", {
      order_id: input.order_id,
      code,
    })
    await openException(container, {
      kind: "refund_failed",
      severity: "high",
      store_id: input.store_id,
      order_id: input.order_id,
      subject_type: "return_request",
      subject_id: input.return_request_id,
      dedupe_key: `refund_supplier_read:${input.order_id}:${input.return_request_id}`,
      reason_code: "supplier_orders_unreadable",
      evidence: { code },
      recommended_action: "retry_refund_when_supplier_orders_readable",
      retry_eligible: true,
    })
    throw new PostPurchaseError(
      "supplier_orders_unreadable",
      503,
      "the order's supplier orders could not be read; nothing was refunded, retry is safe"
    )
  }
  return supplierCancelledQuantities(ordered, rows)
}

export async function createRefund(
  container: Resolver,
  input: {
    store_id: string
    order_id: string
    amount_minor: number
    currency: string
    reason_code: RefundReasonCode
    return_request_id?: string | null
    idempotency_key: string
    actor: Actor
  }
) {
  if (input.currency !== "eur")
    throw new PostPurchaseError(
      "currency_unsupported",
      409,
      "refunds run in EUR only (Stripe TEST store)"
    )
  const facts = await orderFacts(container, input.order_id, input.store_id)
  const payment = singlePayment(facts)
  return postPurchase(container).createRefundRequest({
    store_id: input.store_id,
    order_id: input.order_id,
    payment,
    amount_minor: input.amount_minor,
    currency: input.currency,
    reason_code: input.reason_code,
    return_request_id: input.return_request_id ?? null,
    // B119-08 D1: the module caps a return-linked refund at the return's value.
    ...(input.return_request_id
      ? {
          return_value: {
            ordered: facts.lines.map((l) => ({
              order_line_id: l.order_line_id,
              quantity: l.quantity,
              total_minor: l.total_minor ?? null,
            })),
            shipping_total_minor: facts.shipping_total_minor ?? null,
            // B165-06: supplier-cancelled units count as returned for shipping.
            cancelled: await supplierCancelledLines(
              container,
              { ...input, return_request_id: input.return_request_id },
              facts.lines
            ),
          },
        }
      : {}),
    idempotency_key: input.idempotency_key,
    actor: input.actor,
  })
}

/**
 * One governed submission attempt (brief items 3 and 4):
 * requested -> awaiting_approval, then `authorize(refund.execute)` with the
 * request's order, amount, currency and reason bound; only on allow the
 * attempt is committed as `submitted`/sent, then Stripe TEST is called with
 * the attempt's idempotency key, and the answer is recorded.
 *
 * Governance is confirmed on a final answer (succeeded with the amount, or
 * failed) and that is recorded on the request, so reconcile can repeat a
 * lost confirm. A pending or unknown answer keeps the reservation
 * `reserved` (it counts as spent) until reconciliation finds the final
 * state; confirming `uncertain` would need an admin to release it even
 * after Stripe answers, so only a mismatch is confirmed `uncertain`.
 *
 * A `failed` request is resubmitted with `retry: true` (admin user): the
 * request stays `failed` until governance allows the new attempt, so a
 * denied retry never leaves it stuck in `approved`.
 */
export async function executeRefund(
  container: Resolver,
  input: {
    refund_request_id: string
    store_id: string
    approval_id?: string
    retry?: boolean
    actor: Actor
  }
) {
  // AG-015-12 (IR-W2-51 F3): the money move runs under the order's lock,
  // like Medusa's admin cancel, refund and capture routes.
  const { order_id } = await postPurchase(container).getRefund(
    input.refund_request_id,
    input.store_id
  )
  try {
    return await withOrderMoneyLock(container, order_id, () =>
      executeRefundLocked(container, input)
    )
  } catch (e) {
    if (e instanceof OrderBusyError)
      throw new PostPurchaseError(ORDER_BUSY_CODE, 409, e.message)
    throw e
  }
}

/** IR-W2-131 M2: no refund while a shipment_after_cancel exception is open. */
async function assertNoShipmentAfterCancelHold(
  container: Resolver,
  order_id: string
): Promise<void> {
  const exception_id = await shipmentAfterCancelHold(container, order_id)
  if (exception_id)
    throw new PostPurchaseError(REFUND_HELD_CODE, 409, REFUND_HELD_MESSAGE, {
      exception_id,
    })
}

async function executeRefundLocked(
  container: Resolver,
  input: Parameters<typeof executeRefund>[1]
) {
  const service = postPurchase(container)
  let refund: RefundRow = await service.getRefund(
    input.refund_request_id,
    input.store_id
  )
  await assertNoShipmentAfterCancelHold(container, refund.order_id)
  let retry_payment: PaymentFacts | null = null
  // Fresh order facts for governance (market, data_observed_at) and a retry.
  const facts = await orderFacts(container, refund.order_id, input.store_id)
  const data_observed_at = new Date().toISOString()
  if (refund.status === "failed") {
    if (!input.retry)
      throw new PostPurchaseError(
        "invalid_state",
        409,
        "a failed refund is resubmitted with retry"
      )
    if (input.actor.type !== "admin")
      throw new PostPurchaseError(
        "admin_required",
        403,
        "only an admin user may retry a refund"
      )
    // IR-W2-136 M1: a provider reversal still owes its ledger correction.
    refund = await finishProviderReversal(container, refund)
    refund = await confirmFinal(container, refund)
    retry_payment = singlePayment(facts, refund.payment_id)
    await assertEarlierAttemptsClear(container, refund)
  } else if (input.retry) {
    throw new PostPurchaseError(
      "invalid_state",
      409,
      "only a failed refund is retried"
    )
  }
  if (refund.status === "requested") {
    refund = await service.submitRefundForApproval({
      refund_request_id: refund.id,
      store_id: input.store_id,
      actor: input.actor,
    })
  }
  if (
    refund.status !== "awaiting_approval" &&
    refund.status !== "approved" &&
    refund.status !== "failed"
  )
    throw new PostPurchaseError(
      "invalid_state",
      409,
      `a ${refund.status} refund is not submitted`
    )
  if (!refund.provider_payment_ref)
    throw new PostPurchaseError(
      "payment_ref_missing",
      409,
      "the payment has no provider reference to refund"
    )
  // B132-02: every submission re-checks the amount against fresh payment
  // facts (money may have been refunded elsewhere since the request).
  if (!retry_payment && refund.payment_id)
    retry_payment = singlePayment(facts, refund.payment_id)
  const attempt = refund.attempt + 1
  // SEC-0915-58: refuse a self-approved approval before governance consumes it.
  if (input.approval_id)
    await assertNotSelfApproved(container, {
      approval_id: input.approval_id,
      store_id: input.store_id,
      requested_by_id: refund.requested_by_id,
    })
  // SEC-0915-57: a new key for every authorize call, never a replayed allow.
  const seq = await service.claimGovernanceSeq({
    refund_request_id: refund.id,
    store_id: input.store_id,
  })
  const governance_key = refundGovernanceKey(refund.id, attempt, seq)
  const governance = resolveGovernance(container)
  let authorization: Authorization
  try {
    authorization = await governance.authorize({
      actor: input.actor,
      action: "refund.execute",
      store_id: input.store_id,
      market: facts.market,
      data_observed_at,
      resource: { type: "refund_request", id: refund.id },
      // Stripe TEST moves no real money (D-020): simulation budgets only,
      // and never allowed in production. A live refund path needs "live"
      // and an owner decision (contract text proposed in the report).
      effect_mode: "simulation",
      amount_minor: refund.amount_minor,
      currency: refund.currency,
      params: refundGovernanceParams(refund),
      risk: "high",
      approval_id: input.approval_id,
      idempotency_key: governance_key,
    })
  } catch {
    authorization = {
      decision: "deny",
      policy_version: "unavailable",
      reasons: ["governance_unavailable"],
    }
  }
  if (authorization.decision !== "allow") {
    const r = await service.recordRefundGovernance({
      refund_request_id: refund.id,
      store_id: input.store_id,
      authorization,
    })
    if (authorization.decision === "require_approval")
      throw new PostPurchaseError(
        "approval_required",
        403,
        "this refund needs an approval",
        {
          reasons: authorization.reasons,
          approval_request_id: authorization.approval_request_id,
          refund: r,
        }
      )
    await openException(container, {
      kind: "governance_denied",
      severity: "medium",
      store_id: input.store_id,
      order_id: refund.order_id,
      subject_type: "refund_request",
      subject_id: refund.id,
      dedupe_key: `governance_denied:${refund.id}`,
      reason_code: authorization.reasons[0] ?? "denied",
      evidence: { attempt, reasons: authorization.reasons.slice(0, 10) },
      recommended_action: "review_governance_decision",
    })
    throw new PostPurchaseError(
      "governance_denied",
      403,
      "governance denied this refund",
      { reasons: authorization.reasons, refund: r }
    )
  }
  // The allow may rest on an approval: checked again now that it is decided
  // and consumed (a pending approval can be decided between the two checks).
  if (authorization.approval_id) {
    try {
      await assertNotSelfApproved(container, {
        approval_id: authorization.approval_id,
        store_id: input.store_id,
        requested_by_id: refund.requested_by_id,
      })
    } catch (e) {
      await releaseUnsentReservation(container, refund, governance_key)
      throw e
    }
  }
  // A concurrent caller claims its own key and reservation; only one wins
  // the attempt here and the loser releases its reservation.
  let sent: RefundRow
  try {
    sent = await service.beginRefundSubmission({
      refund_request_id: refund.id,
      store_id: input.store_id,
      attempt,
      governance_key,
      authorization,
      actor: input.actor,
      retry_payment,
    })
  } catch (e) {
    await releaseUnsentReservation(container, refund, governance_key)
    throw e
  }
  let outcome: ProviderOutcome
  try {
    outcome = await resolveRefundExecutor(container).create(
      {
        payment_intent_id: sent.provider_payment_ref as string,
        amount_minor: sent.amount_minor,
        currency: sent.currency,
        idempotency_key: refundProviderKey(sent.id, attempt),
        refund_request_id: sent.id,
        attempt,
      },
      authorization
    )
  } catch (e) {
    // Refused before any request (not configured, not a test key): nothing sent.
    outcome =
      e instanceof StripeRefundRefused
        ? { kind: "rejected", code: e.code }
        : { kind: "unknown", code: "executor_error" }
  }
  const rec = await service.recordRefundOutcome({
    refund_request_id: sent.id,
    store_id: input.store_id,
    attempt,
    answer: { source: "create", outcome },
    actor: input.actor,
  })
  const refundOut = await afterOutcome(container, rec, attempt)
  return {
    refund: refundOut,
    attempt,
    outcome: rec.classified.attempt_state,
  }
}

/**
 * Resolves a `submitted` refund by asking Stripe for the attempt's refund
 * (lookup by the attempt's idempotency key in the refund metadata). Never
 * re-sends. For a final refund it repeats what may have been lost: the
 * governance confirm and, when succeeded, the ledger entry.
 */
export async function reconcileRefund(
  container: Resolver,
  input: { refund_request_id: string; store_id: string; actor: Actor }
) {
  const service = postPurchase(container)
  const refund = await service.getRefund(
    input.refund_request_id,
    input.store_id
  )
  if (refund.status === "succeeded" || refund.status === "failed") {
    // IR-W2-136 M1: the sweep finishes a pending provider reversal itself.
    let r = await finishProviderReversal(container, refund)
    r = await confirmFinal(container, r)
    if (r.status === "succeeded") r = await book(container, r)
    return { refund: r, outcome: refund.status }
  }
  if (refund.status !== "submitted" || !refund.provider_payment_ref)
    throw new PostPurchaseError(
      "invalid_state",
      409,
      "only a submitted, succeeded or failed refund is reconciled"
    )
  const lookup = await resolveRefundExecutor(container)
    .lookup({
      payment_intent_id: refund.provider_payment_ref,
      idempotency_key: refundProviderKey(refund.id, refund.attempt),
    })
    .catch(() => ({ kind: "unknown" as const, code: "executor_error" }))
  const rec = await service.recordRefundOutcome({
    refund_request_id: refund.id,
    store_id: input.store_id,
    attempt: refund.attempt,
    answer: { source: "lookup", lookup, settle_ms: settleMsFromEnv() },
    actor: input.actor,
  })
  const r = await afterOutcome(container, rec, refund.attempt)
  return { refund: r, outcome: rec.classified.attempt_state }
}

/**
 * Confirms the final outcome of the current attempt to governance once
 * (confirm is idempotent on the key) and records that it did. A failed
 * confirm is logged and left for the next reconcile.
 */
/**
 * IR-W2-07 L1: `authorize` reserved budget under `governance_key`, but the
 * submission was refused (a concurrent cancel, a capacity or state change).
 * Nothing was sent for this key, so the reservation is confirmed `failed`
 * (as contract 4.4 does for a not-sent supplier attempt), unless the refund
 * row now carries that same key: then a concurrent caller won this attempt
 * and owns the reservation.
 */
async function releaseUnsentReservation(
  container: Resolver,
  refund: RefundRow,
  governance_key: string
): Promise<void> {
  try {
    const now = await postPurchase(container).getRefund(
      refund.id,
      refund.store_id
    )
    if (now.governance_key === governance_key) return
    await resolveGovernance(container).confirm(
      { idempotency_key: governance_key },
      { status: "failed" }
    )
  } catch {
    warn(container, "governance.release_failed", {
      refund_request_id: refund.id,
    })
  }
}

/**
 * IR-W2-07 M1: before a failed refund is resubmitted under a new provider
 * key, every earlier attempt is looked up by its own key. The retry goes on
 * only when each one moved no money; a refund found pending or succeeded
 * opens a critical discrepancy and blocks the retry, and an attempt that
 * cannot be checked blocks it until the provider answers.
 */
async function assertEarlierAttemptsClear(
  container: Resolver,
  r: RefundRow
): Promise<void> {
  await checkAttempts(container, r, "retry")
}

type FoundSucceeded = {
  attempt: number
  refund: Extract<ProviderLookup, { kind: "found" }>["refund"]
}

/**
 * Looks up every attempt of a failed refund at the provider by its own key.
 * An attempt that failed with a local refusal (nothing was sent, IR-W2-31
 * L3) needs no lookup. Throws `earlier_attempt_unchecked` while an attempt
 * cannot be checked. Money that may have moved opens a critical discrepancy
 * and throws `earlier_attempt_found`, except in "cancel" mode when exactly
 * one attempt's refund is found succeeded in the exact amount and currency:
 * that one is returned, so the caller resolves the request as succeeded
 * (IR-W2-31 M2).
 */
async function checkAttempts(
  container: Resolver,
  r: RefundRow,
  mode: "retry" | "cancel"
): Promise<FoundSucceeded | null> {
  if (!r.provider_payment_ref) return null
  const executor = resolveRefundExecutor(container)
  // One submitted -> failed transition per attempt, in attempt order.
  const failedCodes = (
    await postPurchase(container).getRefund(r.id, r.store_id)
  ).transitions
    .filter((t) => t.from_status === "submitted" && t.to_status === "failed")
    .map((t) => t.reason_code)
  const moved: { attempt: number; lookup: ProviderLookup }[] = []
  for (let attempt = 1; attempt <= r.attempt; attempt++) {
    if (LOCAL_REFUSAL_CODES.includes(failedCodes[attempt - 1] ?? "")) continue
    let lookup: ProviderLookup
    try {
      lookup = await executor.lookup({
        payment_intent_id: r.provider_payment_ref,
        idempotency_key: refundProviderKey(r.id, attempt),
      })
    } catch {
      lookup = { kind: "unknown", code: "executor_error" }
    }
    const check = checkEarlierAttempt(lookup)
    if (check === "clear") continue
    if (check === "unknown")
      throw new PostPurchaseError(
        "earlier_attempt_unchecked",
        409,
        "an earlier attempt could not be checked at the provider; try again later",
        { attempt }
      )
    moved.push({ attempt, lookup })
    if (mode === "retry") break
  }
  if (!moved.length) return null
  const only = moved[0]
  if (
    mode === "cancel" &&
    moved.length === 1 &&
    only.lookup.kind === "found" &&
    classifyProviderOutcome(
      { amount_minor: r.amount_minor, currency: r.currency },
      { kind: "refund", refund: only.lookup.refund }
    ).next === "succeeded"
  )
    return { attempt: only.attempt, refund: only.lookup.refund }
  await openException(container, {
    kind: "reconciliation_discrepancy",
    severity: "critical",
    store_id: r.store_id,
    order_id: r.order_id,
    subject_type: "refund_request",
    subject_id: r.id,
    dedupe_key: `refund_${mode}_blocked:${r.id}:a${only.attempt}`,
    reason_code: "earlier_attempt_refund_found",
    evidence: {
      attempt: only.attempt,
      attempts_found: moved.map((m) => m.attempt).slice(0, 10),
      current_attempt: r.attempt,
      provider_status:
        only.lookup.kind === "found" ? only.lookup.refund.status : null,
    },
    recommended_action: "check_refund_in_stripe_dashboard",
  })
  throw new PostPurchaseError(
    "earlier_attempt_found",
    409,
    mode === "retry"
      ? "an earlier attempt of this refund exists at the provider; it is not retried"
      : "a refund of this request exists at the provider; it is not cancelled",
    { attempt: only.attempt }
  )
}

/**
 * IR-W2-31 M2: a failed refund whose Stripe refund was found succeeded is
 * resolved as succeeded, booked to the ledger (idempotent key) and confirmed
 * to governance as succeeded. When governance already holds `failed` for that
 * key (the reservation was released) or the attempt's key is not the current
 * one, only an admin can correct the budget: a discrepancy says so.
 */
async function resolveFoundSucceeded(
  container: Resolver,
  r: RefundRow,
  found: FoundSucceeded,
  actor: Actor
): Promise<RefundRow> {
  const wasConfirmed = !!r.governance_confirmed_at
  let resolved = await postPurchase(container).resolveFailedAsSucceeded({
    refund_request_id: r.id,
    store_id: r.store_id,
    checked_attempt: r.attempt,
    found_attempt: found.attempt,
    refund: found.refund,
    actor,
  })
  let budgetFixed = false
  if (found.attempt === r.attempt && r.governance_key) {
    if (!wasConfirmed) {
      resolved = await confirmFinal(container, resolved)
      budgetFixed = !!resolved.governance_confirmed_at
    } else {
      try {
        await resolveGovernance(container).confirm(
          { idempotency_key: r.governance_key },
          { status: "succeeded", amount_minor: r.amount_minor }
        )
        budgetFixed = true
      } catch {
        budgetFixed = false
      }
    }
  }
  if (!budgetFixed)
    await openException(container, {
      kind: "reconciliation_discrepancy",
      severity: "high",
      store_id: r.store_id,
      order_id: r.order_id,
      subject_type: "refund_request",
      subject_id: r.id,
      dedupe_key: `refund_found_budget:${r.id}`,
      reason_code: "governance_budget_needs_correction",
      evidence: {
        found_attempt: found.attempt,
        current_attempt: r.attempt,
        amount_minor: r.amount_minor,
        currency: r.currency,
      },
      recommended_action: "resolve_governance_reservation",
    })
  return book(container, resolved)
}

async function confirmFinal(
  container: Resolver,
  r: RefundRow
): Promise<RefundRow> {
  if (r.governance_confirmed_at || !r.governance_key) return r
  if (r.status !== "succeeded" && r.status !== "failed") return r
  try {
    await resolveGovernance(container).confirm(
      { idempotency_key: r.governance_key },
      r.status === "succeeded"
        ? { status: "succeeded", amount_minor: r.amount_minor }
        : { status: "failed" }
    )
    return await postPurchase(container).markGovernanceConfirmed({
      refund_request_id: r.id,
      store_id: r.store_id,
      attempt: r.attempt,
    })
  } catch {
    warn(container, "governance.confirm_failed", { refund_request_id: r.id })
    return r
  }
}

/** Confirms governance, books the ledger entry and opens exceptions for one recorded answer. */
async function afterOutcome(
  container: Resolver,
  rec: OutcomeRecord,
  attempt: number
): Promise<RefundRow> {
  let r = rec.refund
  if (!rec.applied) {
    if (rec.late_refund)
      await openException(container, {
        kind: "reconciliation_discrepancy",
        severity: "critical",
        store_id: r.store_id,
        order_id: r.order_id,
        subject_type: "refund_request",
        subject_id: r.id,
        dedupe_key: `refund_late_answer:${r.id}:a${attempt}`,
        reason_code: "late_provider_refund",
        evidence: { attempt, current_attempt: r.attempt },
        recommended_action: "check_refund_in_stripe_dashboard",
      })
    return r
  }
  if (rec.classified.next === "succeeded") {
    r = await confirmFinal(container, r)
    return book(container, r)
  }
  if (rec.classified.next === "failed") {
    r = await confirmFinal(container, r)
    await openException(container, {
      kind: "refund_failed",
      severity: "high",
      store_id: r.store_id,
      order_id: r.order_id,
      subject_type: "refund_request",
      subject_id: r.id,
      dedupe_key: `refund_failed:${r.id}:a${r.attempt}`,
      reason_code: rec.classified.code,
      evidence: {
        attempt: r.attempt,
        outcome_code: rec.classified.code,
        provider_refund_id: r.provider_refund_id ?? null,
      },
      recommended_action: "retry_or_cancel_refund",
    })
    return r
  }
  if (rec.classified.attempt_state === "uncertain") {
    await openException(container, {
      kind: "payment_uncertain",
      severity: "high",
      store_id: r.store_id,
      order_id: r.order_id,
      subject_type: "refund_request",
      subject_id: r.id,
      dedupe_key: `refund_uncertain:${r.id}:a${r.attempt}`,
      reason_code: rec.classified.code,
      evidence: { attempt: r.attempt, outcome_code: rec.classified.code },
      recommended_action: "reconcile_refund",
    })
  } else if (rec.classified.attempt_state === "mismatch") {
    // Money moved, but not as approved: counts as spent until an admin resolves it.
    if (r.governance_key)
      await resolveGovernance(container)
        .confirm({ idempotency_key: r.governance_key }, { status: "uncertain" })
        .catch(() =>
          warn(container, "governance.confirm_failed", {
            refund_request_id: r.id,
          })
        )
    await openException(container, {
      kind: "reconciliation_discrepancy",
      severity: "critical",
      store_id: r.store_id,
      order_id: r.order_id,
      subject_type: "refund_request",
      subject_id: r.id,
      dedupe_key: `refund_mismatch:${r.id}:a${r.attempt}`,
      reason_code: rec.classified.code,
      evidence: {
        attempt: r.attempt,
        provider_refund_id: r.provider_refund_id,
      },
      recommended_action: "check_refund_in_stripe_dashboard",
    })
  }
  return r
}

type Ledger = {
  record(input: Record<string, unknown>): Promise<{ entry: { id: string } }>
}

async function refundBookingKey(
  container: Resolver,
  r: RefundRow
): Promise<string> {
  const base = refundLedgerKey(r.store_id, r.id)
  const reversals = await postPurchase(container).countProviderReversals(r.id)
  return reversals > 0 ? `${base}:r${reversals}` : base
}

/**
 * Writes the ledger reference for a succeeded refund, once: the entry's
 * idempotency key is per refund request, so a repeat returns the same
 * entry. A failure leaves `ledger_entry_id` empty; reconcile books it later.
 */
async function book(container: Resolver, r: RefundRow): Promise<RefundRow> {
  if (r.status !== "succeeded" || r.ledger_entry_id) return r
  // Customer e-mail (AG-013-12): ids only; the dispatcher dedupes a replay.
  await emitCustomerEvent(
    container,
    AC_REFUND_SUCCEEDED,
    {
      store_id: r.store_id,
      refund_request_id: r.id,
    },
    { template: "refund-issued", subject: `${r.store_id}:${r.id}` }
  )
  try {
    const ledger = container.resolve(FINANCE_LEDGER_MODULE) as Ledger
    const { entry } = await ledger.record({
      store_id: r.store_id,
      order_id: r.order_id,
      refund_request_id: r.id,
      kind: "customer_refund_ref",
      amount_minor: -r.amount_minor,
      currency: r.currency,
      status: "confirmed",
      // Stripe TEST (governed as simulation): ledger source stripe_test (contract 13).
      source: REFUND_LEDGER_SOURCE,
      source_ref: refundLedgerSourceRef(r.provider_refund_id ?? r.id),
      // B134-09: a booking after a provider reversal needs its own key (the
      // first one now nets to zero); the first booking keeps the old key.
      idempotency_key: await refundBookingKey(container, r),
      occurred_at: (r.succeeded_at ?? new Date()).toISOString(),
      recorded_by: "post_purchase",
    })
    return await postPurchase(container).markRefundBooked({
      refund_request_id: r.id,
      store_id: r.store_id,
      ledger_entry_id: entry.id,
    })
  } catch {
    warn(container, "ledger.record_failed", { refund_request_id: r.id })
    return r
  }
}

// ----- provider refund failures (B134-09) -----------------------------------------

type LedgerCorrect = {
  correct(input: Record<string, unknown>): Promise<{ entry: { id: string } }>
}

const PROVIDER_ACTOR: Actor = { type: "system", id: "stripe_webhook" }

/**
 * Stripe reports that a refund failed (`refund.failed`, or a refund update
 * with status failed/canceled): the customer did not get the money. Safe to
 * replay and to receive out of order:
 * - submitted (Stripe's answer not final yet): recorded as the provider's
 *   outcome of the current attempt (failed), as reconcile would;
 * - succeeded: reversed to failed (`reverseSucceededRefund`), a critical
 *   `refund_failed` exception is opened (dedupe per provider refund), and
 *   the booked ledger entry gets a reversing correction (append-only,
 *   idempotent key), after which the request's ledger link is dropped. A
 *   crash in between is finished by Stripe's retry of the event;
 * - already failed by this path: only the unfinished steps run again;
 * - a refund of another attempt, an unknown refund, or any other state:
 *   logged, nothing changes.
 * The failed request keeps its amount committed until an admin retries it
 * (new attempt, new keys) or cancels it.
 */
/**
 * IR-W2-136 M1: writes the reversing correction of a provider-reversed
 * refund's booked ledger entry (append-only, idempotent key per entry) and
 * drops the link. A no-op for any other row. Called by the webhook, the
 * reconcile sweep (`listRefundsToReconcile` lists these rows), retry and
 * cancel, so the correction never depends on Stripe redelivering the event.
 * Throws when the ledger write fails.
 */
async function finishProviderReversal(
  container: Resolver,
  r: RefundRow
): Promise<RefundRow> {
  const entryId = r.ledger_entry_id
  if (r.status !== "failed" || r.outcome_code !== REVERSED_CODE || !entryId)
    return r
  const ledger = container.resolve(FINANCE_LEDGER_MODULE) as LedgerCorrect
  await ledger.correct({
    store_id: r.store_id,
    corrects_entry_id: entryId,
    amount_minor: r.amount_minor,
    currency: r.currency,
    source: REFUND_LEDGER_SOURCE,
    source_ref: refundLedgerSourceRef(r.provider_refund_id ?? r.id),
    idempotency_key: `${refundLedgerKey(r.store_id, r.id)}:reversal:${entryId}`,
    occurred_at: new Date().toISOString(),
    recorded_by: "post_purchase",
  })
  return postPurchase(container).markRefundLedgerReversed({
    refund_request_id: r.id,
    store_id: r.store_id,
    ledger_entry_id: entryId,
  })
}

export async function handleProviderRefundFailure(
  container: Resolver,
  f: ProviderRefundFailure
): Promise<{ handled: boolean; refund_request_id?: string }> {
  const service = postPurchase(container)
  const r = await service.findRefundForProvider({
    provider_refund_id: f.id,
    refund_request_id: f.refund_request_id,
  })
  const ignore = (reason: string) => {
    warn(container, "refund.provider_failure_ignored", {
      provider_refund_id: f.id,
      refund_request_id: r?.id ?? null,
      reason,
    })
    return { handled: false, refund_request_id: r?.id }
  }
  if (!r) return ignore("unknown_refund")
  if (r.provider_refund_id && r.provider_refund_id !== f.id)
    return ignore("other_provider_refund")
  if (!r.provider_refund_id && f.attempt !== null && f.attempt !== r.attempt)
    return ignore("other_attempt")

  if (r.status === "submitted") {
    const rec = await service.recordRefundOutcome({
      refund_request_id: r.id,
      store_id: r.store_id,
      attempt: r.attempt,
      answer: {
        source: "create",
        outcome: {
          kind: "refund",
          refund: {
            id: f.id,
            status: f.status,
            amount_minor: f.amount_minor,
            currency: f.currency,
          },
        },
      },
      actor: PROVIDER_ACTOR,
    })
    await afterOutcome(container, rec, r.attempt)
    return { handled: rec.applied, refund_request_id: r.id }
  }

  let current = r
  if (r.status === "succeeded") {
    if (r.provider_refund_id !== f.id) return ignore("not_linked")
    if (f.amount_minor !== r.amount_minor || f.currency !== r.currency)
      warn(container, "refund.provider_failure_amount_mismatch", {
        refund_request_id: r.id,
        provider_refund_id: f.id,
      })
    current = (
      await service.reverseSucceededRefund({
        refund_request_id: r.id,
        store_id: r.store_id,
        provider_refund_id: f.id,
        provider_status: f.status,
        actor: PROVIDER_ACTOR,
      })
    ).refund
  } else if (!(r.status === "failed" && r.outcome_code === REVERSED_CODE)) {
    return ignore(`state_${r.status}`)
  }

  // Ops first, so a failing ledger write never hides the failure.
  await openException(container, {
    kind: "refund_failed",
    severity: "critical",
    store_id: current.store_id,
    order_id: current.order_id,
    subject_type: "refund_request",
    subject_id: current.id,
    dedupe_key: `refund_provider_failed:${current.id}:${f.id}`,
    reason_code: REVERSED_CODE,
    evidence: {
      attempt: current.attempt,
      provider_refund_id: f.id,
      provider_status: f.status,
      failure_reason: f.failure_reason,
    },
    recommended_action: "contact_customer_and_retry_or_cancel_refund",
  })

  const entryId = current.ledger_entry_id
  // Throws on failure: the webhook answers 5xx and Stripe redelivers; the
  // reconcile sweep, a retry and a cancel also finish it (IR-W2-136 M1).
  current = await finishProviderReversal(container, current)
  warn(container, "refund.provider_failed", {
    refund_request_id: current.id,
    provider_refund_id: f.id,
    reversed_entry: entryId ?? null,
  })
  return { handled: true, refund_request_id: current.id }
}

/**
 * Cancels a refund. A failed refund holds its amount until it is cancelled
 * (SEC-0915-56): every attempt is first looked up at the provider by its own
 * key (except attempts refused locally before sending). Only when none moved
 * money is the final outcome confirmed to governance and the request
 * cancelled (bound to the attempt that was checked). When exactly one
 * attempt's refund is found succeeded, the request is resolved as succeeded
 * instead (IR-W2-31 M2); any other money found blocks the cancel.
 */
export async function cancelRefund(
  container: Resolver,
  input: {
    refund_request_id: string
    store_id: string
    reason_code: string
    actor: Actor
  }
) {
  const service = postPurchase(container)
  const refund = await service.getRefund(
    input.refund_request_id,
    input.store_id
  )
  if (refund.status !== "failed") return service.cancelRefund(input)
  // IR-W2-136 M1: write a pending provider reversal before the cancel.
  await finishProviderReversal(container, refund)
  // Look up first (IR-W2-31 M2): a found refund must not be confirmed failed.
  const found = await checkAttempts(container, refund, "cancel")
  if (found) return resolveFoundSucceeded(container, refund, found, input.actor)
  const r = await confirmFinal(container, refund)
  return service.cancelRefund({ ...input, checked_attempt: r.attempt })
}

/** Resubmits a failed refund (admin user): a new attempt with new keys, through governance. */
export async function retryRefund(
  container: Resolver,
  input: {
    refund_request_id: string
    store_id: string
    approval_id?: string
    actor: Actor
  }
) {
  return executeRefund(container, { ...input, retry: true })
}

// ----- returns --------------------------------------------------------------------

export async function createReturn(
  container: Resolver,
  input: {
    store_id: string
    order_id: string
    lines: { order_line_id: string; quantity: number }[]
    reason_code: ReturnReasonCode
    idempotency_key: string
    actor: Actor
    now?: Date
  }
) {
  const facts = await orderFacts(container, input.order_id, input.store_id)
  for (const l of input.lines) {
    const line = facts.lines.find((x) => x.order_line_id === l.order_line_id)
    if (!line)
      throw new PostPurchaseError(
        "line_not_in_order",
        409,
        "a returned line is not part of the order"
      )
    if (!(l.quantity <= line.quantity))
      throw new PostPurchaseError(
        "quantity_exceeds_order",
        409,
        "a returned quantity is more than was ordered"
      )
  }
  const { policy, source } = resolveReturnPolicy(
    returnPoliciesFromEnv(),
    input.store_id,
    facts.market
  )
  const evaluation = evaluateReturn(policy, {
    delivered_at: facts.delivered_at ? new Date(facts.delivered_at) : null,
    now: input.now ?? new Date(),
    reason_code: input.reason_code,
  })
  return postPurchase(container).createReturnRequest({
    store_id: input.store_id,
    order_id: input.order_id,
    market: facts.market,
    lines: input.lines,
    ordered: facts.lines.map((l) => ({
      order_line_id: l.order_line_id,
      quantity: l.quantity,
    })),
    reason_code: input.reason_code,
    idempotency_key: input.idempotency_key,
    policy,
    policy_source: source,
    evaluation,
    actor: input.actor,
  })
}

/**
 * An admin user's decision on a return. Authorising goes through governance
 * `return.authorise` (internal action, default level 3: needs an approval
 * bound to this return); reject and escalate are the admin's own decision.
 */
export async function decideReturn(
  container: Resolver,
  input: {
    return_request_id: string
    store_id: string
    decision: "authorise" | "reject" | "escalate"
    reason_code: string
    approval_id?: string
    actor: Actor
  }
) {
  const service = postPurchase(container)
  let authorization: Authorization | null = null
  if (input.decision === "authorise") {
    const ret = await service.getReturn(input.return_request_id, input.store_id)
    // SEC-0915-58: refused before governance consumes the approval (IR-W2-31 L4).
    if (input.approval_id)
      await assertNotSelfApproved(container, {
        approval_id: input.approval_id,
        store_id: input.store_id,
        requested_by_id: ret.requested_by_id,
      })
    const governance = resolveGovernance(container)
    try {
      authorization = await governance.authorize({
        actor: input.actor,
        action: "return.authorise",
        store_id: input.store_id,
        market: ret.market,
        resource: { type: "return_request", id: ret.id },
        effect_mode: "live",
        // The order facts behind the evaluation were read when it was created.
        data_observed_at: new Date(ret.created_at).toISOString(),
        params: {
          return_request_id: ret.id,
          order_id: ret.order_id,
          lines: ret.lines,
          reason_code: ret.reason_code,
        },
        risk: "medium",
        approval_id: input.approval_id,
        idempotency_key: `return:${ret.id}:authorise:${input.approval_id ?? "direct"}`,
      })
    } catch {
      authorization = {
        decision: "deny",
        policy_version: "unavailable",
        reasons: ["governance_unavailable"],
      }
    }
    if (authorization.decision === "require_approval")
      throw new PostPurchaseError(
        "approval_required",
        403,
        "authorising this return needs an approval",
        {
          reasons: authorization.reasons,
          approval_request_id: authorization.approval_request_id,
        }
      )
    if (authorization.decision === "deny")
      throw new PostPurchaseError(
        "governance_denied",
        403,
        "governance denied authorising this return",
        { reasons: authorization.reasons }
      )
    if (authorization.approval_id)
      await assertNotSelfApproved(container, {
        approval_id: authorization.approval_id,
        store_id: input.store_id,
        requested_by_id: ret.requested_by_id,
      })
  }
  const decided = await service.decideReturn({ ...input, authorization })
  await emitReturnChanged(container, decided)
  return decided
}

async function emitReturnChanged(
  container: Resolver,
  r: { id: string; store_id: string; status: string }
) {
  const template = returnTemplateFor(r.status)
  await emitCustomerEvent(
    container,
    AC_RETURN_STATE_CHANGED,
    { store_id: r.store_id, return_request_id: r.id, status: r.status },
    template ? { template, subject: `${r.store_id}:${r.id}` } : undefined
  )
}

type ApprovalReader = {
  getApproval(
    id: string,
    scope: { store_id?: string | null }
  ): Promise<{
    actor_id: string
    decided_by: string | null
    decision: string
  }>
}

/**
 * SEC-0915-58 (governance 6.3, four eyes): the user who decided an approval
 * must be neither the one who asked for the refund or return nor the actor
 * governance recorded as the approval's requester. The bound governance
 * must expose `getApproval`; when it does not, or the approval cannot be
 * read, the step is refused (fail closed). An undecided approval passes
 * here and governance itself refuses it.
 */
async function assertNotSelfApproved(
  container: Resolver,
  input: { approval_id: string; store_id: string; requested_by_id: string }
): Promise<void> {
  let approval: Awaited<ReturnType<ApprovalReader["getApproval"]>>
  try {
    const g = container.resolve(GOVERNANCE_PORT_KEY) as Partial<ApprovalReader>
    if (!g || typeof g.getApproval !== "function")
      throw new Error("no approval reader")
    approval = await g.getApproval(input.approval_id, {
      store_id: input.store_id,
    })
  } catch {
    throw new PostPurchaseError(
      "approval_unverifiable",
      403,
      "the approval could not be checked for four eyes"
    )
  }
  if (!approval.decided_by) return
  if (
    approval.decided_by === input.requested_by_id ||
    approval.decided_by === approval.actor_id
  )
    throw new PostPurchaseError(
      "self_approval",
      403,
      "an approval must be decided by another admin user than the requester"
    )
}

export async function advanceReturn(
  container: Resolver,
  input: {
    return_request_id: string
    store_id: string
    to: "in_transit" | "received" | "closed" | "cancelled"
    reason_code: string
    supplier_return_ref?: string | null
    evidence_ref?: string | null
    actor: Actor
  }
) {
  const advanced =
    input.to === "closed"
      ? await closeReturn(container, input)
      : await postPurchase(container).advanceReturn(input)
  await emitReturnChanged(container, advanced)
  return advanced
}

/** Ordinary admin refusals: no money was due yet, nothing for operations. */
const CLOSE_PLAIN_REFUSALS = new Set([
  "invalid_state",
  "invalid_transition",
  "invalid_request",
  "return_not_found",
  "admin_required",
  // supplierCancelledLines already opened its own retry-eligible exception.
  "supplier_orders_unreadable",
])

/**
 * B171-11 (DEC return-close-refund): closing a received return creates its
 * refund through the capped return refund (module closeReturn: one
 * transaction, idempotent per return). The flow reads the order's payment
 * and paid line and shipping totals, as createRefund does. If the refund
 * cannot be created, nothing is closed and one `refund_failed` exception
 * opens per return (dedupe key), retry-eligible: a retry of the close is
 * safe. A return that already has a refund (admin-created) closes by the
 * old rule; any other state answers the module's 409.
 */
async function closeReturn(
  container: Resolver,
  input: {
    return_request_id: string
    store_id: string
    reason_code: string
    evidence_ref?: string | null
    actor: Actor
  }
) {
  const service = postPurchase(container)
  const ret = await service.getReturn(input.return_request_id, input.store_id)
  if (ret.status !== "received" || ret.refund_request_id)
    return service.advanceReturn({ ...input, to: "closed" })
  try {
    const facts = await orderFacts(container, ret.order_id, input.store_id)
    const payment = singlePayment(facts)
    if (payment.currency !== "eur")
      throw new PostPurchaseError(
        "currency_unsupported",
        409,
        "refunds run in EUR only (Stripe TEST store)"
      )
    const { return_request } = await service.closeReturn({
      return_request_id: input.return_request_id,
      store_id: input.store_id,
      reason_code: input.reason_code,
      evidence_ref: input.evidence_ref ?? null,
      payment,
      return_value: {
        ordered: facts.lines.map((l) => ({
          order_line_id: l.order_line_id,
          quantity: l.quantity,
          total_minor: l.total_minor ?? null,
        })),
        shipping_total_minor: facts.shipping_total_minor ?? null,
        cancelled: await supplierCancelledLines(
          container,
          {
            order_id: ret.order_id,
            store_id: input.store_id,
            return_request_id: input.return_request_id,
          },
          facts.lines
        ),
      },
      actor: input.actor,
    })
    return return_request
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? "unknown").slice(
      0,
      64
    )
    if (!CLOSE_PLAIN_REFUSALS.has(code)) {
      warn(container, "return_close_refund_failed", {
        return_request_id: input.return_request_id,
        code,
      })
      await openException(container, {
        kind: "refund_failed",
        severity: "high",
        store_id: input.store_id,
        order_id: ret.order_id,
        subject_type: "return_request",
        subject_id: input.return_request_id,
        dedupe_key: `return_close_refund:${input.return_request_id}`,
        reason_code: "return_close_refund_failed",
        evidence: { code },
        recommended_action: "fix_cause_then_close_return_again",
        retry_eligible: true,
      })
    }
    throw e
  }
}

// ----- risk -----------------------------------------------------------------------

export function riskRulesFromEnv(
  env: Record<string, string | undefined> = process.env
): RiskRules {
  const raw = env.POST_PURCHASE_RISK_RULES
  if (raw === undefined || raw.trim() === "") return DEFAULT_RISK_RULES
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = null
  }
  const r = riskRulesSchema.safeParse(parsed)
  if (!r.success)
    throw new PostPurchaseError(
      "risk_rules_invalid",
      409,
      "POST_PURCHASE_RISK_RULES does not match the rules schema"
    )
  return r.data
}

/**
 * Screens one order (brief item 1) and stores the result; a `risk_review`
 * decision opens a `risk_review` exception. The order_ops transition to
 * `risk_review` belongs to the order flow (AG-009-01), which calls this.
 */
export async function screenOrderRisk(
  container: Resolver,
  input: { order_id: string; store_id: string; actor: Actor }
) {
  const read = await resolveRiskFacts(container).read(input.order_id)
  if (!read || read.store_id !== input.store_id)
    throw new PostPurchaseError("order_not_found", 404, "order not found")
  const result = assessOrderRisk(read.facts, riskRulesFromEnv())
  const service = postPurchase(container)
  let { assessment, created } = await service.recordRiskAssessment({
    store_id: input.store_id,
    result,
    actor: input.actor,
  })
  // B135-03: a held order waits for an owner approval to release it
  // (governance action order.risk_release, level 3: owner approval). Requested here so the
  // approval is pending when the hold starts; a governance error never
  // lifts the hold (the release route can request it again).
  let approval_request_id: string | null = null
  if (assessment.decision === "risk_review") {
    try {
      const a = await authorizeRiskRelease(container, {
        assessment,
        actor: SYSTEM_RISK_ACTOR,
      })
      if (a.decision === "require_approval")
        approval_request_id = a.approval_request_id
    } catch {
      console.warn(
        formatLog("post-purchase", "risk.approval_request_failed", {
          order_id: input.order_id,
        })
      )
    }
  }
  if (assessment.decision === "risk_review" && !assessment.exception_id) {
    const exception_id = await openException(container, {
      kind: "risk_review",
      severity: assessment.level === "high" ? "high" : "medium",
      store_id: input.store_id,
      order_id: input.order_id,
      subject_type: "order",
      subject_id: input.order_id,
      dedupe_key: `risk_review:${input.order_id}`,
      reason_code: assessment.reasons[0] ?? "risk_review",
      evidence: {
        assessment_id: assessment.id,
        rule_version: assessment.rule_version,
        score: assessment.score,
        reasons: assessment.reasons,
        ...(approval_request_id ? { approval_request_id } : {}),
      },
      recommended_action: "review_order_risk",
    })
    if (exception_id)
      assessment = await service.linkRiskException({
        assessment_id: assessment.id,
        store_id: input.store_id,
        exception_id,
      })
  }
  return { assessment, created }
}

const SYSTEM_RISK_ACTOR = { type: "system" as const, id: "risk_screening" }

/**
 * B135-03: governance check for releasing a risk hold. The approval binds
 * the order, its total and the assessment's rule version and reasons, so an
 * approval for one assessment cannot release another. `approval_id` is the
 * owner's approved request when releasing.
 */
export async function authorizeRiskRelease(
  container: Resolver,
  input: {
    assessment: Pick<
      RiskRow,
      "id" | "order_id" | "store_id" | "rule_version" | "reasons" | "facts"
    >
    actor: { type: "admin" | "system" | "agent"; id: string }
    approval_id?: string
  }
): Promise<Authorization> {
  const a = input.assessment
  const facts = await orderFacts(container, a.order_id, a.store_id)
  const total = (a.facts as { order_total_minor?: unknown }).order_total_minor
  const currency = (a.facts as { currency?: unknown }).currency
  return resolveGovernance(container).authorize({
    actor: input.actor,
    action: "order.risk_release",
    store_id: a.store_id,
    market: facts.market,
    resource: { type: "order", id: a.order_id },
    effect_mode: "live",
    ...(typeof total === "number" && typeof currency === "string"
      ? { amount_minor: total, currency }
      : {}),
    params: {
      assessment_id: a.id,
      rule_version: a.rule_version,
      reasons: a.reasons,
    },
    risk: "high",
    data_observed_at: new Date().toISOString(),
    ...(input.approval_id ? { approval_id: input.approval_id } : {}),
    idempotency_key: input.approval_id
      ? `risk_release:${a.order_id}:${input.approval_id}`
      : `risk_release:${a.order_id}:request:${Date.now()}`,
  })
}

/** The newest risk assessment of an order, or 404. */
export async function latestRiskAssessment(
  container: Resolver,
  input: { order_id: string; store_id: string }
): Promise<RiskRow> {
  const [row] = await postPurchase(container).listRiskResults({
    store_id: input.store_id,
    order_id: input.order_id,
    limit: 1,
  })
  if (!row)
    throw new PostPurchaseError(
      "not_found",
      404,
      "no risk assessment for this order"
    )
  return row
}

// ----- supplier submission gate -------------------------------------------------------

/**
 * True while order operations holds the order in `risk_review`. An order
 * without an order_ops row (created by an admin directly) is not held; any
 * other read error propagates, so the gate fails closed.
 */
/** The order's order_ops status, or null when it has none (or no order_ops module). */
async function orderOpsStatus(
  container: Resolver,
  input: { order_id: string; store_id: string }
): Promise<string | null> {
  let ops: { get(o: string, s: string): Promise<{ status: string }> }
  try {
    ops = container.resolve(ORDER_OPS_MODULE) as typeof ops
  } catch {
    return null
  }
  try {
    return (await ops.get(input.order_id, input.store_id)).status
  } catch (e) {
    if ((e as { code?: unknown })?.code === "not_found") return null
    throw e
  }
}

/**
 * The cancelled-order, pending-refund and risk-review check for supplier submission
 * (brief item 5). For the lead to call from the supplier order submission
 * step; refuses with 409 `supplier_submission_blocked` and the reasons.
 *
 * IR-263: a succeeded refund blocks only when it covers every line of the
 * supplier order (or the whole payment): `refund_settled`. Partial, shipping
 * and goodwill refunds that cannot cover its lines never block. A refund that
 * covers some of its lines, or that the records cannot place on lines, holds
 * the purchase (`refund_review`) and opens an ops exception, so a person
 * sees it. Without `supplier_order` every order line counts as its line.
 */
export async function assertSupplierSubmissionAllowed(
  container: Resolver,
  input: {
    order_id: string
    store_id: string
    supplier_order?: {
      id: string
      items: { order_line_id: string; quantity: number }[]
    }
  }
): Promise<void> {
  const facts = await orderFacts(container, input.order_id, input.store_id)
  const ops = await orderOpsStatus(container, input)
  const service = postPurchase(container)
  // B185-03: our succeeded Stripe refunds are not in Medusa's refunds, so
  // the supplier flow's captured-minus-refunded check misses them.
  const refunds = await service.succeededRefundsForGate(
    input.order_id,
    facts.currency
  )
  const cur = String(facts.currency ?? "").toLowerCase()
  const captured = facts.payments
    .filter((p) => String(p.currency ?? "").toLowerCase() === cur)
    .reduce<number | null>(
      (a, p) =>
        a === null || !Number.isSafeInteger(p.captured_minor)
          ? null
          : a + p.captured_minor,
      0
    )
  const coverage = refundCoverage({
    captured_minor: captured,
    refunds,
    supplier_lines:
      input.supplier_order?.items ??
      facts.lines.map((l) => ({
        order_line_id: l.order_line_id,
        quantity: l.quantity,
      })),
    order_lines: facts.lines,
  })
  const reasons = supplierSubmissionBlockers({
    risk_review_open: ops === "risk_review",
    // A customer cancel request parks supplier submission (B106-03): without
    // this an admin submit, or a runner step already past its state read,
    // bought from the supplier after the customer asked to cancel.
    cancellation_open: ops === "cancellation_requested" || ops === "cancelled",
    order_status: facts.status,
    order_canceled_at: facts.canceled_at,
    has_pending_refund: await service.hasPendingRefund(input.order_id),
    has_settled_refund: coverage.verdict === "settled",
    refund_review_open: coverage.verdict === "review",
  })
  if (coverage.verdict === "review") {
    const subject = input.supplier_order
      ? { type: "supplier_order", id: input.supplier_order.id }
      : { type: "order", id: input.order_id }
    await openException(container, {
      kind: "reconciliation_discrepancy",
      severity: "high",
      store_id: input.store_id,
      order_id: input.order_id,
      subject_type: subject.type,
      subject_id: subject.id,
      dedupe_key: `supplier_refund_review:${subject.id}`,
      reason_code:
        coverage.unclear_lines.length > 0
          ? "refund_coverage_unclear"
          : "refund_covers_lines",
      evidence: {
        refunded_minor: coverage.refunded_minor,
        captured_minor: captured,
        currency: cur,
        covered_lines: coverage.covered_lines.slice(0, 50),
        unclear_lines: coverage.unclear_lines.slice(0, 50),
      },
      recommended_action: "remove_refunded_lines_or_release",
    })
  }
  if (reasons.length > 0)
    throw new PostPurchaseError(
      "supplier_submission_blocked",
      409,
      "the order is cancelled, has a cancellation request, is held for risk review, has a refund in progress, is already refunded or has a refund to review",
      { reasons }
    )
}

// ----- reconcile sweep ------------------------------------------------------------------

/** The sweep runs only when `POST_PURCHASE_SCHEDULE=on` (default off). */
export const postPurchaseScheduleOn = (
  env: Record<string, string | undefined> = process.env
) => env.POST_PURCHASE_SCHEDULE === "on"

/**
 * Reconciles refunds that need it (submitted, or final with a lost confirm or
 * ledger entry). Bounded, one refund failing never stops the others, and it
 * never re-sends a refund (reconcileRefund only looks up).
 */
export async function reconcileRefundsSweep(
  container: Resolver,
  limit = 25,
  env: Record<string, string | undefined> = process.env
) {
  if (!postPurchaseScheduleOn(env))
    return { ran: false as const, checked: 0, failed: 0 }
  const rows = await postPurchase(container).listRefundsToReconcile(limit)
  let failed = 0
  for (const r of rows) {
    try {
      await reconcileRefund(container, {
        refund_request_id: r.id,
        store_id: r.store_id,
        actor: { type: "system", id: "job_refund_reconcile" },
      })
    } catch (e) {
      failed++
      warn(container, "refund_reconcile_sweep.failed", {
        refund_request_id: r.id,
        error: e instanceof Error ? e.name : "unknown",
      })
    }
    // Fair order: a refund that keeps failing goes to the back of the queue
    // instead of starving newer ones (the list is oldest-checked first).
    await postPurchase(container)
      .touchRefundChecked(r.id)
      .catch(() => undefined)
  }
  return { ran: true as const, checked: rows.length, failed }
}

// ----- Stripe refund webhooks (B183-09) ---------------------------------------------

export type RefundWebhookResult =
  | "applied"
  | "ignored"
  | "unknown_refund"
  | "binding_mismatch"
  | "failed_after_succeeded"

/**
 * Applies a verified `refund.failed` or `charge.refund.updated` event to the
 * refund request it is about. The event's refund object is treated exactly
 * like a reconcile lookup that found it (same classifier and state guard), so:
 * - only a `submitted` request on the same attempt changes; a replay or an
 *   out-of-order event for a final request changes nothing (a refund object
 *   for another attempt or refund id that may have moved money is escalated
 *   by afterOutcome as late_provider_refund);
 * - `succeeded` needs exactly the approved amount and currency, so an amount
 *   above (or below) the approved refund is a mismatch with a critical
 *   exception, never booked;
 * - `failed` marks the request failed, confirms governance and opens a
 *   refund_failed exception. Nothing is ever re-sent: a retry stays an admin
 *   action (retryRefund).
 * A refund recorded `succeeded` that Stripe later reports failed is not
 * flipped (the ledger entry is booked): a critical exception asks a person.
 * Read errors throw, so the webhook answers 500 and Stripe retries.
 */
export async function applyStripeRefundEvent(
  container: Resolver,
  ev: {
    event_type: string
    refund_id: string
    refund_request_id: string | null
    attempt: number | null
    payment_intent_id: string | null
    status: ProviderRefund["status"]
    amount_minor: number
    currency: string
    /**
     * The guard runs the B134-09 failure recorder next, which opens the
     * exception for a refund that failed after it succeeded and reverses the
     * booking: do not open a second one here.
     */
    recorder_follows?: boolean
  }
): Promise<{ result: RefundWebhookResult; refund_request_id?: string }> {
  const service = postPurchase(container)
  const r = await service.findRefundForProviderEvent({
    refund_request_id: ev.refund_request_id,
    provider_refund_id: ev.refund_id,
  })
  if (!r) return { result: "unknown_refund" }
  const bindingOk =
    !!r.provider_payment_ref &&
    ev.payment_intent_id === r.provider_payment_ref &&
    (r.provider_refund_id === null || r.provider_refund_id === ev.refund_id) &&
    (ev.attempt === null || ev.attempt <= r.attempt)
  // A late refund for an older attempt has its own provider_refund_id: let
  // the outcome path escalate it instead of calling it a binding mismatch.
  const olderAttempt =
    ev.attempt !== null &&
    ev.attempt < r.attempt &&
    !!r.provider_payment_ref &&
    ev.payment_intent_id === r.provider_payment_ref
  if (!bindingOk && !olderAttempt) {
    await openException(container, {
      kind: "reconciliation_discrepancy",
      severity: "critical",
      store_id: r.store_id,
      order_id: r.order_id,
      subject_type: "refund_request",
      subject_id: r.id,
      dedupe_key: `refund_webhook_binding:${r.id}:${ev.refund_id}`,
      reason_code: "refund_event_binding_mismatch",
      evidence: {
        provider_refund_id: ev.refund_id,
        event_type: ev.event_type,
        attempt: r.attempt,
        event_attempt: ev.attempt,
      },
      recommended_action: "check_refund_in_stripe_dashboard",
    })
    return { result: "binding_mismatch", refund_request_id: r.id }
  }
  const attempt = ev.attempt ?? r.attempt
  const refund: ProviderRefund = {
    id: ev.refund_id,
    status: ev.status,
    amount_minor: ev.amount_minor,
    currency: ev.currency,
  }
  if (
    r.status === "succeeded" &&
    attempt === r.attempt &&
    r.provider_refund_id === ev.refund_id &&
    (ev.status === "failed" || ev.status === "canceled")
  ) {
    if (ev.recorder_follows)
      return { result: "failed_after_succeeded", refund_request_id: r.id }
    await openException(container, {
      kind: "refund_failed",
      severity: "critical",
      store_id: r.store_id,
      order_id: r.order_id,
      subject_type: "refund_request",
      subject_id: r.id,
      dedupe_key: `refund_failed_after_success:${r.id}:${ev.refund_id}`,
      reason_code: "provider_failed_after_succeeded",
      evidence: {
        provider_refund_id: ev.refund_id,
        attempt: r.attempt,
        provider_status: ev.status,
        ledger_entry_id: r.ledger_entry_id ?? null,
      },
      recommended_action: "check_refund_in_stripe_dashboard",
    })
    return { result: "failed_after_succeeded", refund_request_id: r.id }
  }
  if (!r.sent_at) {
    // Never sent by us: a refund object that may have moved money anyway
    // needs a person; a failed or canceled one changes nothing.
    if (ev.status !== "failed" && ev.status !== "canceled")
      await openException(container, {
        kind: "reconciliation_discrepancy",
        severity: "critical",
        store_id: r.store_id,
        order_id: r.order_id,
        subject_type: "refund_request",
        subject_id: r.id,
        dedupe_key: `refund_webhook_unsent:${r.id}:${ev.refund_id}`,
        reason_code: "refund_event_for_unsent_request",
        evidence: { provider_refund_id: ev.refund_id, status: r.status },
        recommended_action: "check_refund_in_stripe_dashboard",
      })
    return { result: "ignored", refund_request_id: r.id }
  }
  // From here the shared outcome path decides: only a submitted request on
  // the same attempt changes; a replay or out-of-order event for a final
  // request is not applied, and a refund object that may have moved money
  // against it is escalated (late_provider_refund).
  const rec = await service.recordRefundOutcome({
    refund_request_id: r.id,
    store_id: r.store_id,
    attempt,
    answer: {
      source: "lookup",
      lookup: { kind: "found", refund },
      settle_ms: settleMsFromEnv(),
    },
    actor: { type: "system", id: "stripe_webhook" },
  })
  await afterOutcome(container, rec, attempt)
  return {
    result: rec.applied ? "applied" : "ignored",
    refund_request_id: r.id,
  }
}
