import { randomBytes } from "node:crypto"
import type { AcEvent } from "../../lib/ops/events"
import type {
  ExceptionKind,
  ExceptionSeverity,
} from "../../lib/ops/exception-port"
import type { OrderOpsStatus } from "../../lib/order-ops/states"
import type { Actor, OrderOpsRow } from "../../modules/order-ops/service"
import type { SupplierOrderRow } from "../../modules/supplier-order/service"
import {
  COST_OVER_AUTHORIZED,
  costOverAuthorized,
  costToleranceMinor,
} from "../../lib/supplier-orders/money-guards"
import { outageBackoffMs } from "../../lib/supplier/outage"
import type { OrderOpsDeps } from "./deps"
import { recoverExpiredNotices, sendDueNotices } from "./notices"
import {
  backoffMs,
  deriveNotices,
  fulfilmentPath,
  fulfilmentProgress,
  type FulfilmentProgress,
  parcelDelayed,
  type TraceSupplierOrder,
} from "./rules"

/**
 * Order operations orchestration (commerce-operations.md 4.1, 4.4, 2.4;
 * AG-009-04): received → payment verified → eligibility → routing →
 * supplier submission → shipment sync → fulfilled → completed.
 *
 * - Payment is verified only from Medusa's captured payment of our Stripe
 *   provider (the signed webhook path, read through the supplier-order
 *   OrderFacts source); a redirect or storefront call never reaches here.
 * - One worker advances an order at a time (lease on the order_ops row).
 *   Every step is idempotent and every transition is conditional on the
 *   expected status, so a crash between steps resumes from the committed
 *   status after the lease expires, and a repeated call changes nothing.
 * - Supplier orders are created, submitted and synced only through the
 *   supplier-order workflow functions (crash-safe submission lives there).
 * - Every stuck state opens an exception through the ExceptionPort and
 *   retries are bounded: when they run out the order waits for an admin.
 */

export const CONSUMER = "order_ops"
export const SYSTEM: Actor = { type: "system", id: "order_ops" }
const MAX_STEPS = 12

/** Bounds per waiting step (attempts counted on the order_ops row). */
export const LIMITS = {
  payment: { max: 8, base_ms: 60_000, cap_ms: 3_600_000 },
  routing: { max: 5, base_ms: 15 * 60_000, cap_ms: 6 * 3_600_000 },
  submission: { max: 20, base_ms: 60_000, cap_ms: 3_600_000 },
  uncertain: { max: 6, base_ms: 30 * 60_000, cap_ms: 6 * 3_600_000 },
  step_failure: { max: 10, base_ms: 60_000, cap_ms: 3_600_000 },
} as const

const SO_ACCEPTED = new Set([
  "accepted",
  "processing",
  "partially_shipped",
  "shipped",
  "delivered",
])
const SO_SYNCABLE = new Set([
  "accepted",
  "processing",
  "partially_shipped",
  "shipped",
])
const SO_SUBMITTABLE = new Set(["draft", "submission_pending"])
const SO_STOP = new Set([
  "rejected",
  "cancelled",
  "manual_intervention",
  "cancellation_requested",
])

type Move = {
  kind: "move"
  path: OrderOpsStatus[]
  reason: string
  evidence_ref?: string | null
}
type Wait = {
  kind: "wait"
  reason: string
  next_in_ms: number | null
  count: boolean
}
type StepResult = Move | Wait

const move = (
  path: OrderOpsStatus[],
  reason: string,
  evidence_ref: string | null = null
): Move => ({
  kind: "move",
  path,
  reason,
  evidence_ref,
})
const wait = (
  reason: string,
  next_in_ms: number | null,
  count: boolean
): Wait => ({
  kind: "wait",
  reason,
  next_in_ms,
  count,
})

/** A bounded, counted wait: backoff while attempts remain, else stop and wait for an admin or an event. */
function bounded(
  row: OrderOpsRow,
  reason: string,
  limit: { max: number; base_ms: number; cap_ms: number }
): Wait {
  if (row.attempts + 1 >= limit.max)
    return wait(`${reason}:retries_exhausted`, null, true)
  return wait(
    reason,
    backoffMs(row.attempts, limit.base_ms, limit.cap_ms),
    true
  )
}

async function exception(
  deps: OrderOpsDeps,
  row: OrderOpsRow,
  kind: ExceptionKind,
  reason_code: string,
  severity: ExceptionSeverity,
  recommended_action: string,
  subject: { type: string; id: string } = { type: "order", id: row.order_id },
  evidence: Record<string, unknown> = {}
) {
  const ok = await deps.openException({
    kind,
    severity,
    store_id: row.store_id,
    order_id: row.order_id,
    subject_type: subject.type,
    subject_id: subject.id,
    dedupe_key: `${kind}:${subject.id}:${reason_code}`,
    reason_code,
    evidence: { order_ops_status: row.status, reason_code, ...evidence },
    responsible_role: "operations",
    recommended_action,
    retry_eligible: false,
    approval_required: false,
  })
  if (!ok)
    deps.log("warn", "exception.open_failed", {
      order_id: row.order_id,
      kind,
      reason: reason_code,
    })
}

const codeOf = (e: unknown): string | null => {
  const c = (e as { code?: unknown })?.code
  return typeof c === "string" && /^[a-z0-9_]{1,64}$/.test(c) ? c : null
}

// ----- steps -------------------------------------------------------------------------

async function stepPayment(
  deps: OrderOpsDeps,
  row: OrderOpsRow
): Promise<StepResult> {
  const facts = await deps.facts.read(row.order_id)
  const verified = !!facts?.payment.verified
  if (row.status === "received")
    return verified
      ? move(["payment_pending", "payment_verified"], "payment_captured")
      : move(["payment_pending"], "awaiting_payment_verification")
  if (verified) return move(["payment_verified"], "payment_captured")
  const reason = facts
    ? `payment_${facts.payment.reason}`.slice(0, 64)
    : "order_not_found"
  const w = bounded(row, reason, LIMITS.payment)
  if (w.next_in_ms === null)
    await exception(
      deps,
      row,
      "payment_uncertain",
      "payment_not_verified",
      "high",
      "check_payment_in_stripe_and_medusa"
    )
  return w
}

async function stepEligibility(
  deps: OrderOpsDeps,
  row: OrderOpsRow
): Promise<StepResult> {
  if (row.status === "payment_verified") {
    if (!deps.risk)
      return move(["eligibility_pending"], "risk_screening_not_configured")
    // Risk screening (contract 4.8): `risk_review` stops the order for an admin
    // (the screening already opened the risk_review exception); a screening
    // error waits and retries, it never lets an unscreened order through.
    try {
      const a = await deps.risk.screen({
        order_id: row.order_id,
        store_id: row.store_id,
        actor: SYSTEM,
      })
      if (a.decision === "risk_review" && !a.exception_id)
        // The port was unbound or failed inside the screening: open it here,
        // and log an error if that fails too, so the hold is never silent.
        await exception(
          deps,
          row,
          "risk_review",
          "risk_review",
          "medium",
          "review_order_risk"
        )
      return a.decision === "risk_review"
        ? move(["risk_review"], "risk_review")
        : move(["eligibility_pending"], "risk_screened")
    } catch (e) {
      const code = codeOf(e)
      const w = bounded(
        row,
        `risk_screening_failed${code ? `:${code}` : ""}`,
        LIMITS.step_failure
      )
      if (w.next_in_ms === null)
        await exception(
          deps,
          row,
          "risk_review",
          "risk_screening_failed",
          "medium",
          "review_order_risk"
        )
      return w
    }
  }
  const facts = await deps.facts.read(row.order_id)
  if (!facts) return bounded(row, "order_not_found", LIMITS.step_failure)
  if (facts.lines.length === 0) {
    await exception(
      deps,
      row,
      "no_eligible_supplier",
      "no_routable_lines",
      "medium",
      "review_order_lines"
    )
    return move(["manual_intervention"], "no_routable_lines")
  }
  return move(["ready_for_routing"], "eligible")
}

/**
 * Manual fulfilment (B111-03, launch F-06): an order with no supplier order
 * row in any status (rejected and cancelled ones count: such an order stays
 * on the supplier path, conservative) that an operator shipped by hand in
 * Medusa. Null when the order has supplier orders or the deployment reads
 * no shipments. `sos` is the caller's list when it already has one.
 */
async function manualProgress(
  deps: OrderOpsDeps,
  row: OrderOpsRow,
  sos?: SupplierOrderRow[]
): Promise<FulfilmentProgress | null> {
  if (!deps.manualShipment) return null
  if ((sos ?? (await liveSupplierOrders(deps, row))).length > 0) return null
  const m = await deps.manualShipment(row.order_id)
  if (!m) return null
  const ordered = Math.max(0, m.ordered)
  const shipped = Math.min(ordered, Math.max(0, m.shipped))
  return {
    ordered,
    shipped,
    delivered: 0,
    any_shipped: shipped > 0,
    all_shipped: ordered > 0 && shipped >= ordered,
    all_delivered: false,
  }
}

/** Evidence of a manual move: Medusa's own shipment records (IR-W2-97 L2). */
const MANUAL_EVIDENCE = "medusa_shipment"

const manualReason = (path: OrderOpsStatus[]) =>
  path.includes("fulfilled") ? "manual_shipment" : "manual_partial_shipment"

async function stepRouting(
  deps: OrderOpsDeps,
  row: OrderOpsRow
): Promise<StepResult> {
  // Shipped by hand before routing found a supplier: never route it again.
  const manual = await manualProgress(deps, row)
  if (manual?.any_shipped) {
    const path: OrderOpsStatus[] = [
      "in_fulfilment",
      ...(fulfilmentPath("in_fulfilment", manual) ?? []),
    ]
    return move(path, manualReason(path), MANUAL_EVIDENCE)
  }
  try {
    const r = await deps.supplier.createForOrder({
      order_id: row.order_id,
      store_id: row.store_id,
      actor: SYSTEM,
    })
    if (r.status === "routed")
      return move(["routed"], "routed", r.supplier_orders[0]?.id ?? null)
    // The supplier flow opened the no_eligible_supplier exception.
    const w = bounded(
      row,
      `routing_blocked:${r.reasons[0]?.code ?? "blocked"}`,
      LIMITS.routing
    )
    return w.next_in_ms === null
      ? move(["manual_intervention"], "routing_blocked")
      : w
  } catch (e) {
    const code = codeOf(e)
    if (code === "payment_not_verified") {
      await exception(
        deps,
        row,
        "payment_uncertain",
        "payment_not_verified_at_routing",
        "high",
        "check_payment_in_stripe_and_medusa"
      )
      return bounded(row, "payment_not_verified", LIMITS.payment)
    }
    if (code) {
      const w = bounded(row, `routing_refused:${code}`, LIMITS.routing)
      return w.next_in_ms === null
        ? move(["manual_intervention"], `routing_refused:${code}`)
        : w
    }
    throw e
  }
}

async function liveSupplierOrders(
  deps: OrderOpsDeps,
  row: OrderOpsRow
): Promise<SupplierOrderRow[]> {
  const { supplier_orders } = await deps.supplier.service.listScoped(
    { store_id: row.store_id, order_id: row.order_id },
    { limit: 100 }
  )
  return supplier_orders
}

const DEAD = new Set(["rejected", "cancelled"])

/**
 * A supplier order that needs the order to stop: blocked by policy →
 * blocked_by_policy; manual intervention, a cancellation in progress, or a
 * rejected/cancelled one that no newer generation for the same supplier
 * replaced (its lines would never ship) → manual_intervention.
 */
function stopFor(sos: SupplierOrderRow[]): Move | null {
  const blocked = sos.find((s) => s.status === "blocked_by_policy")
  if (blocked)
    return move(
      ["blocked_by_policy"],
      "supplier_order_blocked_by_policy",
      blocked.id
    )
  const replaced = (so: SupplierOrderRow) =>
    sos.some(
      (o) =>
        o.supplier_id === so.supplier_id &&
        o.generation > so.generation &&
        !DEAD.has(o.status)
    )
  const stop = sos.find(
    (s) => SO_STOP.has(s.status) && !(DEAD.has(s.status) && replaced(s))
  )
  return stop
    ? move(["manual_intervention"], `supplier_order_${stop.status}`, stop.id)
    : null
}

/**
 * IR-W2-92 M2: a supplier confirmed a cost above the governance-authorised
 * amount (plus `SUPPLIER_COST_TOLERANCE_MINOR`) → manual_intervention, once
 * per supplier order. The supplier flow opened the `price_changed`
 * exception at the ack. An admin `resume` after reviewing the cost is the
 * acceptance: a supplier order already stopped for this reason (transition
 * with the same reason and evidence) does not stop the order again.
 */
async function costOverStop(
  deps: OrderOpsDeps,
  row: OrderOpsRow,
  live: SupplierOrderRow[]
): Promise<Move | null> {
  const tolerance =
    deps.config.supplier_cost_tolerance_minor ?? costToleranceMinor()
  const over = live.filter((s) => costOverAuthorized(s, tolerance))
  if (over.length === 0) return null
  const { transitions } = await deps.store.history(row.order_id, row.store_id)
  const stopped = new Set(
    transitions
      .filter(
        (t) =>
          t.to === "manual_intervention" &&
          t.reason_code === COST_OVER_AUTHORIZED
      )
      .map((t) => t.evidence_ref)
  )
  const first = over.find((s) => !stopped.has(s.id))
  return first
    ? move(["manual_intervention"], COST_OVER_AUTHORIZED, first.id)
    : null
}

const liveOnly = (sos: SupplierOrderRow[]) =>
  sos.filter((s) => !DEAD.has(s.status))

async function stepSubmission(
  deps: OrderOpsDeps,
  row: OrderOpsRow
): Promise<StepResult> {
  let sos = await liveSupplierOrders(deps, row)
  if (sos.length === 0)
    return bounded(row, "no_supplier_orders", LIMITS.submission)
  const early = stopFor(sos)
  if (early) return early
  const now = deps.now().getTime()
  const refusals: string[] = []
  // B167-04: a supplier in outage is not called; the order stays queued.
  let submitted = 0
  let held: number | null = null
  for (const so of sos) {
    if (!SO_SUBMITTABLE.has(so.status)) continue
    if (so.next_attempt_at && so.next_attempt_at.getTime() > now) continue
    const since = deps.supplier.outage
      ? await deps.supplier.outage(so.supplier_id)
      : null
    if (since) {
      const ms = outageBackoffMs(since, deps.now())
      held = held === null ? ms : Math.min(held, ms)
      continue
    }
    submitted++
    try {
      await deps.supplier.submit({
        supplier_order_id: so.id,
        store_id: row.store_id,
        actor: SYSTEM,
      })
    } catch (e) {
      const code = codeOf(e)
      if (!code) throw e
      refusals.push(code)
    }
  }
  if (held !== null && submitted === 0)
    // Not counted: the order waits for the supplier as long as the outage
    // lasts; the outage watch alerts operations (lib/supplier/outage.ts).
    return wait("supplier_outage", held, false)
  sos = await liveSupplierOrders(deps, row)
  const after = stopFor(sos)
  if (after) return after
  const live = liveOnly(sos)
  if (live.length > 0 && live.every((s) => SO_ACCEPTED.has(s.status))) {
    const over = await costOverStop(deps, row, live)
    if (over) return over
    return move(["in_fulfilment"], "supplier_orders_accepted", live[0].id)
  }
  if (live.some((s) => s.status === "awaiting_approval"))
    // Woken by the supplier-order events once an admin submits with the approval.
    return wait("supplier_order_awaiting_approval", null, false)
  const uncertain = live.find((s) => s.status === "submission_uncertain")
  if (uncertain) {
    // The supplier flow opened supplier_submission_uncertain (awaiting
    // reconciliation, an admin step, M3); when the bounded polling ends the
    // order-level exception says it stopped (B127-03).
    const w = bounded(row, "supplier_order_uncertain", LIMITS.uncertain)
    if (w.next_in_ms === null)
      await exception(
        deps,
        row,
        "supplier_submission_uncertain",
        "supplier_order_uncertain_unresolved",
        "high",
        "reconcile_with_supplier",
        { type: "supplier_order", id: uncertain.id }
      )
    return w
  }
  const due = live
    .filter((s) => s.status === "submission_pending" && s.next_attempt_at)
    .map((s) => s.next_attempt_at!.getTime() - now)
  if (due.length > 0 && refusals.every((c) => c === "retry_backoff"))
    return wait(
      "supplier_order_backoff",
      Math.max(Math.min(...due), 1_000),
      false
    )
  const w = bounded(
    row,
    refusals[0] ? `submission_refused:${refusals[0]}` : "submission_pending",
    LIMITS.submission
  )
  // Bounded retries ran out: the dead-letter must be visible (B127-03).
  if (w.next_in_ms === null)
    await exception(
      deps,
      row,
      "supplier_submission_uncertain",
      "supplier_submission_retries_exhausted",
      "high",
      "check_supplier_order_submission",
      { type: "order", id: row.order_id },
      { last_refusal: refusals[0] ?? null }
    )
  return w
}

async function stepFulfilment(
  deps: OrderOpsDeps,
  row: OrderOpsRow
): Promise<StepResult> {
  const sos = await liveSupplierOrders(deps, row)
  const manual = await manualProgress(deps, row, sos)
  if (manual) {
    // Medusa's own fulfilments are the only evidence; no supplier to poll,
    // so no tracking/overdue exceptions. Delivery is not tracked: a manual
    // order stays fulfilled until an admin completes it.
    const path = fulfilmentPath(row.status, manual)
    if (path) return move(path, manualReason(path), MANUAL_EVIDENCE)
    return wait("manual_fulfilment", null, false)
  }
  for (const so of sos) {
    if (!SO_SYNCABLE.has(so.status) || !so.external_order_ref) continue
    try {
      await deps.supplier.sync({
        supplier_order_id: so.id,
        store_id: row.store_id,
      })
    } catch (e) {
      deps.log("warn", "shipment.sync_failed", {
        order_id: row.order_id,
        supplier_order_id: so.id,
        reason: codeOf(e) ?? "error",
      })
    }
  }
  const trace = await deps.supplier.service.getTrace(row.order_id, row.store_id)
  const supplierOrders =
    trace.supplier_orders as unknown as TraceSupplierOrder[]
  const now = deps.now()
  await deps.store.ensureNotices(
    deriveNotices(row.order_id, row.store_id, supplierOrders, now)
  )
  const progress = fulfilmentProgress(supplierOrders)
  for (const so of supplierOrders)
    for (const s of so.shipments)
      if (
        parcelDelayed(s, now) &&
        !["exception", "lost", "returned_to_sender"].includes(s.status)
      )
        await exception(
          deps,
          row,
          "shipment_delayed",
          "estimate_passed",
          "medium",
          "contact_supplier_or_carrier",
          { type: "shipment", id: s.id },
          { shipment_id: s.id, supplier_order_id: so.id }
        )
  const path = fulfilmentPath(row.status, progress)
  if (path)
    return move(
      path,
      path.includes("completed")
        ? "delivered"
        : path.includes("fulfilled")
          ? "shipped"
          : "partially_shipped"
    )
  const stuck = sos.find((s) => s.status === "manual_intervention")
  if (stuck)
    return move(
      ["manual_intervention"],
      "supplier_order_manual_intervention",
      stuck.id
    )
  const age = now.getTime() - row.status_changed_at.getTime()
  if (
    row.status === "in_fulfilment" &&
    !progress.any_shipped &&
    age >= deps.config.tracking_missing_after_ms
  )
    await exception(
      deps,
      row,
      "tracking_missing",
      "no_shipment_recorded",
      "medium",
      "ask_supplier_for_tracking"
    )
  if (age >= deps.config.fulfilment_max_age_ms) {
    await exception(
      deps,
      row,
      "shipment_delayed",
      "fulfilment_overdue",
      "high",
      "contact_supplier_or_carrier"
    )
    return wait("fulfilment_overdue", null, true)
  }
  return wait("awaiting_shipment_updates", deps.config.sync_interval_ms, false)
}

const STEPS: Partial<
  Record<
    OrderOpsStatus,
    (deps: OrderOpsDeps, row: OrderOpsRow) => Promise<StepResult>
  >
> = {
  received: stepPayment,
  payment_pending: stepPayment,
  payment_verified: stepEligibility,
  eligibility_pending: stepEligibility,
  ready_for_routing: stepRouting,
  routed: stepSubmission,
  in_fulfilment: stepFulfilment,
  partially_fulfilled: stepFulfilment,
  fulfilled: stepFulfilment,
}

// ----- entry points ------------------------------------------------------------------

export type AdvanceResult = {
  status: OrderOpsStatus | "busy" | "not_found"
  reason: string | null
}

/**
 * Advances one order as far as it can go now. Returns `busy` when another
 * worker holds the order. Never throws for a failing step: the failure is
 * counted and retried with backoff (bounded), and logged by code only.
 */
export async function advanceOrder(
  deps: OrderOpsDeps,
  input: { order_id: string; owner?: string }
): Promise<AdvanceResult> {
  const owner = input.owner ?? `ordops_${randomBytes(8).toString("hex")}`
  // Automated steps are always the system's, also when an admin asked for
  // the advance: the admin is recorded only on their own transition.
  const actor = SYSTEM
  let row = await deps.store.acquire({
    order_id: input.order_id,
    owner,
    lease_ms: deps.config.lease_ms,
  })
  if (!row) return { status: "busy", reason: null }
  let pause: Wait | null = null
  try {
    for (let i = 0; i < MAX_STEPS; i++) {
      const step = STEPS[row.status]
      if (!step) break
      if (i > 0) {
        // Renew the lease before every further step, so a slow run never
        // overlaps a second worker (review L2). Lost means stop here.
        const renewed = await deps.store.acquire({
          order_id: row.order_id,
          owner,
          lease_ms: deps.config.lease_ms,
        })
        if (!renewed) {
          deps.log("warn", "lease.lost", {
            order_id: row.order_id,
            status: row.status,
          })
          return { status: "busy", reason: "lease_lost" }
        }
        row = renewed
      }
      const r = await step(deps, row)
      if (r.kind === "wait") {
        pause = r
        break
      }
      row = await deps.store.transition({
        order_id: row.order_id,
        expected_from: row.status,
        path: r.path,
        actor,
        reason_code: r.reason,
        evidence_ref: r.evidence_ref ?? null,
        owner,
      })
    }
  } catch (e) {
    deps.log("warn", "step.failed", {
      order_id: row.order_id,
      status: row.status,
      reason: codeOf(e) ?? "error",
    })
    pause = bounded(row, "step_failed", LIMITS.step_failure)
  }
  const released = await deps.store.release({
    order_id: row.order_id,
    owner,
    wait: pause
      ? {
          reason: pause.reason,
          next_attempt_at:
            pause.next_in_ms === null
              ? null
              : new Date(deps.now().getTime() + pause.next_in_ms),
          count: pause.count,
          status: row.status,
        }
      : undefined,
  })
  await sendDueNotices(deps, { order_id: row.order_id, limit: 10 })
  return { status: (released ?? row).status, reason: pause?.reason ?? null }
}

/**
 * Consumer of Medusa's `order.placed` (emitted by cart completion, which in
 * this store runs only from the signature-verified Stripe webhook). Creates
 * the order's operations row idempotently (unique per order), then
 * advances it. A duplicate delivery finds the row and the advance changes
 * nothing that already happened.
 */
export async function ingestOrder(
  deps: OrderOpsDeps,
  input: { order_id: string; event_id?: string }
): Promise<
  AdvanceResult | { status: "skipped" | "duplicate"; reason: string | null }
> {
  const facts = await deps.facts.read(input.order_id)
  if (!facts) return { status: "skipped", reason: "order_not_found" }
  if (!facts.store_id) return { status: "skipped", reason: "no_store" }
  const r = await deps.store.ensure({
    order_id: input.order_id,
    store_id: facts.store_id,
    actor: SYSTEM,
    event: input.event_id
      ? { event_id: input.event_id, consumer: CONSUMER }
      : undefined,
  })
  if (r.duplicate_event) return { status: "duplicate", reason: null }
  return advanceOrder(deps, { order_id: input.order_id })
}

/** Business events that wake an order (contract 2.4 and 4.4). */
export const WAKE_EVENTS = [
  "ac.supplier_order.accepted",
  "ac.supplier_order.rejected",
  "ac.supplier_order.uncertain",
  "ac.supplier_order.cancelled",
  "ac.shipment.updated",
  "ac.shipment.delivered",
] as const

/**
 * Consumer of supplier-order and shipment events: marks the event processed
 * and schedules the order in one transaction, then advances it. State is
 * the truth: the event only says "look again".
 */
export async function onBusinessEvent(
  deps: OrderOpsDeps,
  event: AcEvent
): Promise<
  AdvanceResult | { status: "ignored" | "duplicate"; reason: string | null }
> {
  if (!(WAKE_EVENTS as readonly string[]).includes(event?.type))
    return { status: "ignored", reason: "event_type" }
  const order_id = event.entity?.order_id ?? event.correlation_id
  if (typeof order_id !== "string" || typeof event.event_id !== "string")
    return { status: "ignored", reason: "event_shape" }
  const r = await deps.store.scheduleFromEvent({
    order_id,
    event_id: event.event_id,
    consumer: CONSUMER,
  })
  if (!r.found) return { status: "ignored", reason: "no_order_ops" }
  if (r.duplicate) return { status: "duplicate", reason: null }
  return advanceOrder(deps, { order_id })
}

/**
 * Consumer of Medusa's `shipment.created` for order operations (B111-03):
 * schedules the order once per fulfilment (processed-event marker
 * `shipment.created:<fulfillment id>`), then advances it. The advance reads
 * the shipped quantities from Medusa, so a replay, a lost lease or an
 * out-of-order delivery changes nothing that state does not justify.
 */
export async function onManualShipment(
  deps: OrderOpsDeps,
  input: { order_id: string; fulfillment_id: string }
): Promise<
  AdvanceResult | { status: "ignored" | "duplicate"; reason: string | null }
> {
  const r = await deps.store.scheduleFromEvent({
    order_id: input.order_id,
    event_id: `shipment.created:${input.fulfillment_id}`,
    consumer: CONSUMER,
  })
  if (!r.found) return { status: "ignored", reason: "no_order_ops" }
  if (r.duplicate) return { status: "duplicate", reason: null }
  return advanceOrder(deps, { order_id: input.order_id })
}

/** Discovery paging: missingOrderIds takes at most 500 ids; 20 pages cover 10,000 orders per window. */
export const DISCOVERY = { page: 500, max_pages: 20 }

export type SweepResult = {
  discovered: number
  advanced: number
  busy: number
  notices_sent: number
  notices_recovered: number
}

/**
 * The order-ops sweep: creates rows for recent paid orders whose event was
 * lost, advances due orders, recovers notices of crashed senders and sends
 * due notices. Every part is bounded by `limit`; safe to run concurrently
 * (order leases, notice claims).
 */
export async function runOrderOpsSweep(
  deps: OrderOpsDeps,
  input: { limit?: number } = {}
): Promise<SweepResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 25), 1), 200)
  const since = new Date(deps.now().getTime() - deps.config.discovery_window_ms)
  // Page through every order of the discovery window (oldest first) and
  // ingest those without a row, at most `limit` per run, so a burst of
  // orders never hides an older lost one behind the newest page.
  let discovered = 0
  let ingested = 0
  let pages = 0
  for (let skip = 0; ingested < limit; skip += DISCOVERY.page) {
    if (pages++ >= DISCOVERY.max_pages) {
      deps.log("warn", "discovery.window_truncated", { scanned: skip })
      break
    }
    const ids = await deps.recentOrderIds(since, {
      skip,
      take: DISCOVERY.page,
    })
    for (const order_id of await deps.store.missingOrderIds(ids)) {
      if (ingested >= limit) break
      const r = await ingestOrder(deps, { order_id })
      // Only real ingests count toward the limit: an order that is skipped
      // (not found, no store) must not starve later lost orders (R2-L2).
      if (r.status !== "skipped") {
        ingested++
        discovered++
      }
    }
    if (ids.length < DISCOVERY.page) break
  }
  let advanced = 0
  let busy = 0
  for (const order_id of await deps.store.listDue({ limit })) {
    const r = await advanceOrder(deps, { order_id })
    if (r.status === "busy") busy++
    else advanced++
  }
  const notices_recovered = await recoverExpiredNotices(deps, { limit })
  const notices_sent = await sendDueNotices(deps, { limit })
  return { discovered, advanced, busy, notices_sent, notices_recovered }
}
