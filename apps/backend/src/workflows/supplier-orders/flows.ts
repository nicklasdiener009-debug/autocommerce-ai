import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  routeOrder,
  type RoutingInput,
  type RoutingResult,
} from "../../lib/order-ops/routing"
import { assertSupplierSubmissionAllowed } from "../post-purchase/flows"
import {
  resolveGovernance,
  type Authorization,
} from "../../lib/ops/governance-port"
import type { EntryInput } from "../../lib/finance"
import { formatLog } from "../../lib/log"
import {
  cancelLedgerEntries,
  type CancelOutcome,
} from "../../lib/supplier-orders/cancel"
import { SupplierOrderError } from "../../lib/supplier-orders/errors"
import { requestHash } from "../../lib/supplier-orders/hash"
import { resolveConnectors } from "../../lib/supplier-orders/registry"
import type {
  SupplierOrderAck,
  SupplierOrderConnector,
  SupplierOrderRequest,
} from "../../lib/supplier-orders/types"
import { FINANCE_LEDGER_MODULE } from "../../modules/finance-ledger"
import { SupplierOrderModuleError } from "../../modules/supplier-order/errors"
import type {
  Actor,
  ReconciliationResult,
  RecordShipmentInput,
  RecordShipmentStatusInput,
  SubmissionOutcome,
  SupplierOrderRow,
} from "../../modules/supplier-order/service"
import { DEFAULT_RECONCILE_SETTLE_MS } from "../../modules/supplier-order/service"
import {
  resolveOrderFacts,
  resolveRoutingOffers,
  routingRules,
  type OrderFacts,
} from "./sources"
import { emitEvents, openExceptions, settle, supplierOrders } from "./steps"

/**
 * Supplier order workflows (commerce-operations.md 4.4). Plain, ordered
 * steps in the app container rather than a Medusa workflow engine run: a
 * retried or compensated engine step could repeat the network call, and the
 * irreversible send must happen at most once. Every durable change is a
 * module call (its own transaction); a crash between steps leaves a state
 * the next call or the sweep resolves (an expired `sent` → uncertain →
 * reconciliation), never a second send.
 */
type Container = { resolve: (key: string) => unknown }

/** A workflow refusal with optional structured details for the route. */
export class SupplierOrderFlowError extends SupplierOrderModuleError {
  constructor(
    code: string,
    status: 400 | 403 | 404 | 409 | 423,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(code, status, message)
    this.name = "SupplierOrderFlowError"
  }
}

/** Time a connector may take before the attempt counts as maybe sent. */
export const SEND_TIMEOUT_MS = 15_000

async function factsFor(
  container: Container,
  order_id: string,
  store_id: string
): Promise<OrderFacts> {
  const facts = await resolveOrderFacts(container).read(order_id)
  if (!facts || facts.store_id !== store_id) {
    throw new SupplierOrderFlowError("not_found", 404, "order not found")
  }
  return facts
}

function requireVerifiedPayment(facts: OrderFacts) {
  if (!facts.payment.verified) {
    throw new SupplierOrderFlowError(
      "payment_not_verified",
      409,
      "the order has no verified captured payment",
      {
        reason: facts.payment.reason,
      }
    )
  }
}

// ----- create ------------------------------------------------------------------------

/**
 * Routes a paid order and creates draft supplier orders (one per supplier).
 * A blocked routing creates nothing, opens a no_eligible_supplier exception
 * and returns the per-line reasons.
 */
export async function createSupplierOrdersForOrder(
  container: Container,
  input: { order_id: string; store_id: string; actor: Actor; now?: Date }
) {
  const facts = await factsFor(container, input.order_id, input.store_id)
  requireVerifiedPayment(facts)
  const rules = routingRules()
  let routing: RoutingResult
  if (!facts.destination_country) {
    routing = {
      status: "blocked",
      reasons: facts.lines.map((l) => ({
        order_line_id: l.order_line_id,
        code: "destination_unknown" as const,
      })),
    }
  } else if (facts.lines.length === 0) {
    throw new SupplierOrderFlowError(
      "no_lines",
      409,
      "the order has no routable lines"
    )
  } else {
    const offers = await resolveRoutingOffers(container).offersFor([
      ...new Set(facts.lines.map((l) => l.variant_id)),
    ])
    const routingInput: RoutingInput = {
      order_id: facts.order_id,
      store_id: input.store_id,
      destination_country: facts.destination_country,
      currency: facts.currency,
      lines: facts.lines,
      offers,
      rules: {
        max_stock_age_s: rules.max_stock_age_s,
        allow_split: rules.allow_split,
      },
      now: (input.now ?? new Date()).toISOString(),
    }
    routing = routeOrder(routingInput)
  }
  if (routing.status === "blocked") {
    await openExceptions(container, [
      {
        kind: "no_eligible_supplier",
        reason_code: routing.reasons[0]?.code ?? "blocked",
        supplier_order_id: "",
        order_id: facts.order_id,
        store_id: input.store_id,
      },
    ])
    return { status: "blocked" as const, reasons: routing.reasons }
  }
  const registry = resolveConnectors(container)
  const connectors: Record<
    string,
    { id: string; kind: "live" | "simulation" }
  > = {}
  for (const g of routing.groups) {
    const c = registry.forSupplier(g.supplier_id)
    if (c) connectors[g.supplier_id] = { id: c.id, kind: c.kind }
  }
  const r = await supplierOrders(container).createFromRouting({
    order_id: facts.order_id,
    store_id: input.store_id,
    destination_country: facts.destination_country!,
    currency: facts.currency,
    routing,
    order_lines: facts.lines,
    connectors,
    actor: input.actor,
  })
  await settle(container, r)
  return {
    status: "routed" as const,
    supplier_orders: r.supplier_orders,
    created: r.created,
  }
}

// ----- submit --------------------------------------------------------------------------

function toOutcome(e: unknown): SubmissionOutcome {
  if (e instanceof SupplierOrderError) {
    if (e.outcome === "rejected") return { kind: "rejected", code: e.code }
    if (e.outcome === "definitely_not_sent")
      return { kind: "not_sent", code: e.code, retryable: e.retryable }
    return { kind: "uncertain", code: e.code }
  }
  // Anything unexpected after `sent` may have reached the supplier.
  return { kind: "uncertain", code: "unexpected_error" }
}

async function send(
  connector: SupplierOrderConnector,
  request: SupplierOrderRequest,
  idempotency_key: string,
  timeout_ms: number
): Promise<SubmissionOutcome> {
  let timer: NodeJS.Timeout | undefined
  try {
    const ack = await Promise.race<SupplierOrderAck>([
      connector.createOrder(request, { idempotency_key, timeout_ms }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new SupplierOrderError("timeout", "maybe_sent", false)),
          timeout_ms
        )
      }),
    ])
    return { kind: "accepted", ack }
  } catch (e) {
    return toOutcome(e)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * When the supplier's cost and stock data behind this order was observed:
 * the oldest `stock_observed_at` of the current offers that match the
 * order's items (same supplier and supplier variant reference). Governance
 * denies a submission on data older than the catalogue's max_data_age_s.
 * An item without a matching offer or observation time gives `undefined`,
 * which governance treats as stale (fail closed).
 */
export async function offerDataObservedAt(
  container: Container,
  order: {
    supplier_id: string
    items: { variant_id: string; supplier_variant_ref: string }[]
  }
): Promise<string | undefined> {
  if (!order.items?.length) return undefined
  const offers = await resolveRoutingOffers(container).offersFor([
    ...new Set(order.items.map((i) => i.variant_id)),
  ])
  let oldest: number | undefined
  for (const item of order.items) {
    const times = offers
      .filter(
        (o) =>
          o.supplier_id === order.supplier_id &&
          o.variant_id === item.variant_id &&
          o.supplier_variant_ref === item.supplier_variant_ref &&
          typeof o.stock_observed_at === "string"
      )
      .map((o) => Date.parse(o.stock_observed_at as string))
      .filter((t) => !Number.isNaN(t))
    if (times.length === 0) return undefined
    // Several matching offers: the freshest one is what the supplier shows now.
    const t = Math.max(...times)
    oldest = oldest === undefined ? t : Math.min(oldest, t)
  }
  return oldest === undefined ? undefined : new Date(oldest).toISOString()
}

/**
 * One submission attempt (contract 4.4), in this order: payment
 * precondition → connector → claim (fixes the attempt number) → governance
 * authorize with key so:<id>:attempt:<n> → on deny/require-approval close
 * the attempt as not_sent → otherwise commit `sent` → call the connector
 * with the supplier key so:<id>:v1 → record the outcome → confirm with
 * governance.
 */
export async function submitSupplierOrder(
  container: Container,
  input: {
    supplier_order_id: string
    store_id: string
    actor: Actor
    approval_id?: string
    worker_id?: string
    timeout_ms?: number
  }
) {
  const service = supplierOrders(container)
  const order = await service.getSupplierOrder(
    input.supplier_order_id,
    input.store_id
  )
  const facts = await factsFor(container, order.order_id, input.store_id)
  requireVerifiedPayment(facts)
  // Cancelled order or refund in progress: never buy from the supplier
  // (AG-009-03 gate, 409 supplier_submission_blocked).
  await assertSupplierSubmissionAllowed(container, {
    order_id: order.order_id,
    store_id: input.store_id,
    supplier_order: order,
  })
  const connector = resolveConnectors(container).byId(order.connector_id)
  if (!connector || connector.kind !== order.connector_kind) {
    throw new SupplierOrderFlowError(
      "connector_unavailable",
      409,
      "the supplier order's connector is not available"
    )
  }
  let claim: Awaited<ReturnType<typeof service.claimSubmission>>
  try {
    claim = await service.claimSubmission({
      supplier_order_id: order.id,
      store_id: input.store_id,
      worker_id:
        input.worker_id ??
        `${input.actor.type}_${input.actor.id}`.slice(0, 128),
      actor: input.actor,
    })
  } catch (e) {
    await settle(container, e)
    throw e
  }
  const { submission, request } = claim
  const governance = resolveGovernance(container)
  let authorization: Authorization
  try {
    const data_observed_at = await offerDataObservedAt(container, order)
    authorization = await governance.authorize({
      actor: input.actor,
      action: "supplier_order.submit",
      store_id: input.store_id,
      // Governance markets are lowercase ISO codes ("nl", "de").
      market: order.destination_country.toLowerCase(),
      supplier_id: order.supplier_id,
      resource: { type: "supplier_order", id: order.id },
      effect_mode: connector.kind === "simulation" ? "simulation" : "live",
      amount_minor: order.expected_cost_minor,
      currency: order.currency,
      params: {
        supplier_order_id: order.id,
        connector_id: connector.id,
        request_hash: requestHash(request),
        expected_cost_minor: order.expected_cost_minor,
        currency: order.currency,
      },
      risk: "high",
      approval_id: input.approval_id,
      idempotency_key: submission.governance_key,
      data_observed_at,
    })
  } catch {
    authorization = {
      decision: "deny",
      policy_version: "unavailable",
      reasons: ["governance_unavailable"],
    }
  }
  if (authorization.decision !== "allow") {
    const r = await service.recordGovernanceRefusal({
      submission_id: submission.id,
      store_id: input.store_id,
      authorization,
    })
    await settle(container, r)
    if (authorization.decision === "require_approval") {
      throw new SupplierOrderFlowError(
        "approval_required",
        403,
        "this submission needs an approval",
        {
          reasons: authorization.reasons,
          approval_request_id: authorization.approval_request_id,
          supplier_order: r.order,
        }
      )
    }
    throw new SupplierOrderFlowError(
      "governance_denied",
      403,
      "governance denied this submission",
      {
        reasons: authorization.reasons,
        supplier_order: r.order,
      }
    )
  }
  const timeout_ms = input.timeout_ms ?? SEND_TIMEOUT_MS
  const ref = { idempotency_key: submission.governance_key }
  try {
    // A refund or cancellation that landed after the first gate stops the
    // purchase here, before anything is committed as sent. Governance hears
    // `failed`; the claim expires by its lease and the sweep resolves it.
    await assertSupplierSubmissionAllowed(container, {
      order_id: order.order_id,
      store_id: input.store_id,
      supplier_order: order,
    })
    const sent = await service.markSent({
      submission_id: submission.id,
      store_id: input.store_id,
      authorization,
      send_lease_ms: timeout_ms + 60_000,
    })
    await emitEvents(container, sent.events)
  } catch (e) {
    await governance.confirm(ref, { status: "failed" }).catch(() => undefined)
    throw e
  }
  const outcome = await send(
    connector,
    request,
    claim.order.idempotency_key,
    timeout_ms
  )
  let recorded:
    Awaited<ReturnType<typeof service.recordSubmissionOutcome>> | undefined
  try {
    recorded = await service.recordSubmissionOutcome({
      submission_id: submission.id,
      store_id: input.store_id,
      outcome,
    })
    await settle(container, recorded)
  } finally {
    // Something was sent, so governance always hears back. Confirm what was
    // recorded, not the raw connector answer: an ack in the wrong currency is
    // recorded as uncertain, an answer after the lease expired is not
    // applied, and a failed record leaves the attempt uncertain.
    await governance.confirm(ref, confirmation(recorded)).catch(() => undefined)
  }
  return {
    supplier_order: recorded.order,
    outcome: outcome.kind,
    attempt: submission.attempt,
  }
}

/** The governance confirmation for a recorded send outcome (undefined: recording failed). */
export function confirmation(
  recorded: { applied: boolean; order: SupplierOrderRow } | undefined
):
  | { status: "succeeded"; amount_minor?: number }
  | { status: "uncertain" }
  | { status: "failed" } {
  if (!recorded || !recorded.applied) return { status: "uncertain" }
  const { status, confirmed_cost_minor } = recorded.order
  if (status === "accepted")
    return {
      status: "succeeded",
      amount_minor: confirmed_cost_minor ?? undefined,
    }
  if (status === "submission_uncertain") return { status: "uncertain" }
  return { status: "failed" }
}

/** Contract 4.4 settle window for an "absent" reconciliation (env SUPPLIER_RECONCILE_SETTLE_MS). */
export function reconcileSettleMs(env: NodeJS.ProcessEnv = process.env) {
  const raw = env.SUPPLIER_RECONCILE_SETTLE_MS
  const n = raw === undefined || raw === "" ? NaN : Number(raw)
  return Number.isSafeInteger(n) && n >= 0 ? n : DEFAULT_RECONCILE_SETTLE_MS
}

// ----- reconcile -----------------------------------------------------------------------

/**
 * Resolves an uncertain supplier order by asking the connector (contract
 * 4.4). Expired attempts of this order are swept first under its lock, so
 * a crashed worker's order can be reconciled in the same call.
 */
export async function reconcileSupplierOrder(
  container: Container,
  input: { supplier_order_id: string; store_id: string; actor: Actor }
) {
  const service = supplierOrders(container)
  await settle(
    container,
    await service.sweepSupplierOrder({
      supplier_order_id: input.supplier_order_id,
      store_id: input.store_id,
    })
  )
  const order = await service.getSupplierOrder(
    input.supplier_order_id,
    input.store_id
  )
  if (order.status !== "submission_uncertain") {
    throw new SupplierOrderFlowError(
      "invalid_state",
      409,
      "only an uncertain supplier order is reconciled"
    )
  }
  const connector = resolveConnectors(container).byId(order.connector_id)
  let result: ReconciliationResult
  if (!connector) {
    result = { kind: "unknown", code: "connector_unavailable" }
  } else {
    try {
      if (connector.capabilities.find_by_idempotency_key) {
        const snapshot = await connector.getOrder({
          idempotency_key: order.idempotency_key,
        })
        result = snapshot ? { kind: "found", snapshot } : { kind: "absent" }
      } else if (connector.capabilities.get_order && order.external_order_ref) {
        const snapshot = await connector.getOrder({
          external_order_ref: order.external_order_ref,
        })
        result = snapshot
          ? { kind: "found", snapshot }
          : { kind: "unknown", code: "not_found_by_ref" }
      } else {
        result = { kind: "unknown", code: "capability_unsupported" }
      }
    } catch (e) {
      result = {
        kind: "unknown",
        code: e instanceof SupplierOrderError ? e.code : "lookup_failed",
      }
    }
  }
  const r = await service.recordReconciliation({
    supplier_order_id: order.id,
    store_id: input.store_id,
    actor: input.actor,
    result,
    settle_ms: reconcileSettleMs(),
  })
  await settle(container, r)
  if (r.governance) {
    const g = r.governance
    await resolveGovernance(container)
      .confirm(
        { idempotency_key: g.idempotency_key },
        g.status === "succeeded"
          ? { status: "succeeded", amount_minor: g.amount_minor ?? undefined }
          : { status: "failed" }
      )
      .catch(() => undefined)
  }
  return { supplier_order: r.order, result: result.kind }
}

// ----- shipments -----------------------------------------------------------------------

export async function recordShipment(
  container: Container,
  input: RecordShipmentInput
) {
  const r = await supplierOrders(container).recordShipment(input)
  await settle(container, r)
  return r
}

export async function recordShipmentStatus(
  container: Container,
  input: RecordShipmentStatusInput
) {
  const r = await supplierOrders(container).recordShipmentStatus(input)
  await settle(container, r)
  return r
}

/**
 * Pulls fulfilments and tracking from the connector and records them as
 * supplier evidence (idempotent on the supplier's shipment reference).
 * Fulfilment lines are matched to items by supplier variant reference, up
 * to the quantity still open per item.
 */
export async function syncShipmentsFromSupplier(
  container: Container,
  input: { supplier_order_id: string; store_id: string }
) {
  const service = supplierOrders(container)
  const order = await service.getSupplierOrder(
    input.supplier_order_id,
    input.store_id
  )
  if (!order.external_order_ref) {
    throw new SupplierOrderFlowError(
      "invalid_state",
      409,
      "the supplier has not accepted this order"
    )
  }
  const connector = resolveConnectors(container).byId(order.connector_id)
  if (!connector)
    throw new SupplierOrderFlowError(
      "connector_unavailable",
      409,
      "connector not available"
    )
  const ref = { external_order_ref: order.external_order_ref }
  const recorded: string[] = []
  const refused: { external_shipment_ref: string; code: string }[] = []
  if (connector.capabilities.get_fulfilments) {
    const trace = await service.getTrace(order.order_id, input.store_id)
    const mine = trace.supplier_orders.find((s) => s.id === order.id)!
    const shipped = new Map<string, number>()
    for (const s of mine.shipments)
      for (const i of s.items)
        shipped.set(
          i.supplier_order_item_id,
          (shipped.get(i.supplier_order_item_id) ?? 0) + i.quantity
        )
    for (const f of await connector.getFulfilments(ref)) {
      if (
        mine.shipments.some(
          (s) => s.external_shipment_ref === f.external_shipment_ref
        )
      )
        continue
      const items: { supplier_order_item_id: string; quantity: number }[] = []
      let fits = true
      for (const line of f.lines) {
        let left = line.quantity
        for (const item of order.items.filter(
          (i) => i.supplier_variant_ref === line.supplier_variant_ref
        )) {
          const open = item.quantity - (shipped.get(item.id) ?? 0)
          const take = Math.min(open, left)
          if (take > 0) {
            items.push({ supplier_order_item_id: item.id, quantity: take })
            shipped.set(item.id, (shipped.get(item.id) ?? 0) + take)
            left -= take
          }
        }
        if (left > 0) fits = false
      }
      if (!fits || items.length === 0) {
        refused.push({
          external_shipment_ref: f.external_shipment_ref,
          code: "quantity_exceeded",
        })
        continue
      }
      const r = await recordShipment(container, {
        supplier_order_id: order.id,
        store_id: input.store_id,
        source: "supplier",
        external_shipment_ref: f.external_shipment_ref,
        carrier_code: f.carrier_code,
        tracking_number: f.tracking_number,
        tracking_url: f.tracking_url,
        observed_at: f.shipped_at,
        items,
      })
      recorded.push(r.shipment.id)
    }
  }
  const statuses: { external_shipment_ref: string; applied: boolean }[] = []
  if (connector.capabilities.get_tracking) {
    for (const t of await connector.getTracking(ref)) {
      try {
        const r = await recordShipmentStatus(container, {
          store_id: input.store_id,
          supplier_order_id: order.id,
          external_shipment_ref: t.external_shipment_ref,
          status: t.status,
          source: "supplier",
          observed_at: t.observed_at,
          raw_code: t.raw_code,
          estimated_delivery: t.estimated_delivery,
        })
        statuses.push({
          external_shipment_ref: t.external_shipment_ref,
          applied: r.applied,
        })
      } catch (e) {
        if ((e as { status?: number })?.status !== 404) throw e
        statuses.push({
          external_shipment_ref: t.external_shipment_ref,
          applied: false,
        })
      }
    }
  }
  return {
    supplier_order: await service.getSupplierOrder(order.id, input.store_id),
    shipments_recorded: recorded,
    shipments_refused: refused,
    tracking: statuses,
  }
}

// ----- cancel (B111-01) ----------------------------------------------------------------

/** Time a connector may take to answer a cancel before the answer counts as unknown. */
export const CANCEL_TIMEOUT_MS = 15_000

type LedgerPort = {
  record(
    input: EntryInput
  ): Promise<{ entry: { id: string }; created: boolean }>
}

/**
 * Books the cancelled purchase in the ledger (cost and refund, idempotent;
 * see lib/supplier-orders/cancel.ts). Never throws: a failure is logged and
 * reported as `failed`; calling the cancel again retries it.
 */
async function recordCancelLedger(
  container: Container,
  order: SupplierOrderRow,
  opts: { costOnly?: boolean; refunded_minor?: number | null } = {}
): Promise<"recorded" | "none" | "failed"> {
  const all = cancelLedgerEntries(order, new Date(), opts.refunded_minor)
  const entries = opts.costOnly
    ? all.filter((e) => e.kind === "supplier_cost")
    : all
  if (entries.length === 0) return "none"
  try {
    const ledger = container.resolve(FINANCE_LEDGER_MODULE) as LedgerPort
    for (const e of entries) {
      try {
        await ledger.record(e)
      } catch (err) {
        // A repeat call cannot know the supplier's stated amount: the refund
        // booked by the first call (confirmed, or since progressed) stands.
        if (
          e.kind === "supplier_refund" &&
          (err as { code?: string })?.code === "idempotency_conflict"
        )
          continue
        throw err
      }
    }
    return "recorded"
  } catch (e) {
    const log = (() => {
      try {
        return container.resolve(ContainerRegistrationKeys.LOGGER) as {
          warn(m: string): void
        }
      } catch {
        return null
      }
    })()
    log?.warn(
      formatLog("supplier_order", "cancel.ledger_failed", {
        supplier_order_id: order.id,
        code: (e as { code?: string })?.code ?? "ledger_failed",
      })
    )
    return "failed"
  }
}

/**
 * Cancels one supplier order (B111-01). Order of steps, each durable on
 * its own so a crash or a retry resumes safely:
 * 1. requestCancellation (row lock): before purchase -> cancelled locally;
 *    a live purchase -> `cancellation_requested`; in flight / shipped -> 409.
 * 2. connector.cancelOrder (outside any transaction). Asking twice is safe:
 *    a supplier cancel is idempotent, and only the first definite answer is
 *    recorded. A missing connector, an unsupported capability, an error or
 *    a timeout is `unknown`: the order stays parked for a retry.
 * 3. recordCancelOutcome (row lock): cancelled / refused / parked.
 * 4. Ledger: a cancelled purchase books its cost and an equal supplier
 *    refund, idempotent per supplier order (also on a repeat call).
 */
export async function cancelSupplierOrder(
  container: Container,
  input: {
    supplier_order_id: string
    store_id: string
    actor: Actor
    reason_code?: string
  }
) {
  const service = supplierOrders(container)
  const req = await service.requestCancellation({
    supplier_order_id: input.supplier_order_id,
    store_id: input.store_id,
    actor: input.actor,
    reason_code: input.reason_code ?? "admin_cancel",
  })
  await settle(container, req)
  if (req.phase === "cancelled") {
    return {
      supplier_order: req.order,
      result: "cancelled" as const,
      supplier_called: false,
      ledger: req.purchased
        ? await recordCancelLedger(container, req.order)
        : ("none" as const),
    }
  }
  const order = req.order
  const connector = resolveConnectors(container).byId(order.connector_id)
  let outcome: CancelOutcome = "unknown"
  let code: string | null = null
  let called = false
  let refunded_minor: number | null = null
  if (!connector) code = "connector_unavailable"
  else if (!connector.capabilities.cancel_order) code = "capability_unsupported"
  else if (!order.external_order_ref) code = "no_external_ref"
  else {
    let timer: NodeJS.Timeout | undefined
    called = true
    try {
      const answer = await Promise.race([
        connector.cancelOrder({ external_order_ref: order.external_order_ref }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new SupplierOrderError("timeout", "maybe_sent", true)),
            CANCEL_TIMEOUT_MS
          )
        }),
      ])
      outcome = answer.outcome
      refunded_minor = answer.refunded_minor ?? null
      code = `supplier_${answer.outcome}`
    } catch (e) {
      code =
        e instanceof SupplierOrderError && /^[a-z0-9_.-]{1,64}$/.test(e.code)
          ? e.code
          : "cancel_failed"
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  const r = await service.recordCancelOutcome({
    supplier_order_id: order.id,
    store_id: input.store_id,
    actor: input.actor,
    outcome,
    code,
  })
  await settle(container, r)
  return {
    supplier_order: r.order,
    result: r.result,
    supplier_called: called,
    code,
    // A refused or conflicting cancel keeps the purchase: its cost is booked
    // here too, because the accepted-event producer skips an order that was
    // in cancellation when it ran (idempotent with the producer's entry).
    ledger:
      r.result === "cancelled"
        ? await recordCancelLedger(container, r.order, { refunded_minor })
        : r.result === "parked"
          ? ("none" as const)
          : await recordCancelLedger(container, r.order, { costOnly: true }),
  }
}
