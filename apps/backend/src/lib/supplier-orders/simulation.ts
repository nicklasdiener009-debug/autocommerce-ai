import { createHash } from "node:crypto"
import { SupplierOrderError } from "./errors"
import {
  ackSchema,
  cancelResultSchema,
  fulfilmentSchema,
  parseResponse,
  refundInfoSchema,
  returnAckSchema,
  snapshotSchema,
  supplierOrderRequestSchema,
  trackingSchema,
} from "./schemas"
import type {
  OrderCapability,
  SupplierFulfilment,
  SupplierOrderAck,
  SupplierOrderConnector,
  SupplierOrderRequest,
  SupplierOrderSnapshot,
  SupplierRefundInfo,
  SupplierReturnAck,
  SupplierReturnRequest,
  SupplierTracking,
} from "./types"

/**
 * Deterministic, scriptable simulation supplier (commerce-operations.md 4.3).
 * A real code path with `kind: "simulation"`: no network, no money, no
 * personal data. Behaviour is scripted per supplier order id; unscripted
 * orders use the default scenario (`accept`).
 *
 * - accept: the order is accepted; one fulfilment ships every line, tracking
 *   `in_transit`.
 * - reject: the supplier answers no (`rejected`, not retryable).
 * - timeout_before_send: the request never left (`definitely_not_sent`,
 *   retryable); the supplier has nothing.
 * - timeout_after_accept: the supplier stored the order, the answer was lost
 *   (`maybe_sent`); lookup by idempotency key finds it.
 * - invalid_response: the supplier stored the order but answered garbage;
 *   the schema check turns it into `invalid_response`.
 * - partial_shipment: accepted; one fulfilment ships only the first line
 *   (half its quantity, at least 1); with a single line of quantity 1 nothing
 *   ships.
 * - cancel_refused: accepted; cancelOrder answers `refused`.
 * - lost_parcel: accepted; everything ships and tracking reports `lost`.
 *
 * Like a well-behaved supplier API, createOrder is idempotent on the key: a
 * repeat returns the stored order and does not create a second one. The
 * connector counts every createOrder call that reached the "supplier" per
 * key (`sendCount`), which tests use to prove exactly-once sending.
 */
export const SIMULATION_SCENARIOS = [
  "accept",
  "reject",
  "timeout_before_send",
  "timeout_after_accept",
  "invalid_response",
  "partial_shipment",
  "cancel_refused",
  "lost_parcel",
] as const
export type SimulationScenario = (typeof SIMULATION_SCENARIOS)[number]

type StoredOrder = {
  key: string
  request: SupplierOrderRequest
  scenario: SimulationScenario
  external_order_ref: string
  accepted_at: string
  cancelled: boolean
}

export type SimulationOptions = {
  id?: string
  defaultScenario?: SimulationScenario
  now?: () => Date
  /** Artificial latency of createOrder in ms (concurrency tests). */
  latencyMs?: number
}

const ALL: Record<OrderCapability, boolean> = {
  create_order: true,
  get_order: true,
  find_by_idempotency_key: true,
  cancel_order: true,
  get_fulfilments: true,
  get_tracking: true,
  request_return: true,
  get_refund_info: true,
}

const digest = (s: string) => createHash("sha256").update(s).digest("hex")

export class SimulationSupplierOrderConnector implements SupplierOrderConnector {
  readonly id: string
  readonly kind = "simulation" as const
  readonly capabilities: Record<OrderCapability, boolean> = { ...ALL }
  private readonly scripts = new Map<string, SimulationScenario>()
  private readonly byKey = new Map<string, StoredOrder>()
  private readonly byRef = new Map<string, StoredOrder>()
  private readonly sends = new Map<string, number>()
  private defaultScenario: SimulationScenario
  private readonly now: () => Date
  private readonly latencyMs: number

  constructor(opts: SimulationOptions = {}) {
    this.id = opts.id ?? "simulation"
    this.defaultScenario = opts.defaultScenario ?? "accept"
    this.now = opts.now ?? (() => new Date())
    this.latencyMs = opts.latencyMs ?? 0
  }

  /** Scripts the behaviour for one supplier order id. */
  script(supplier_order_id: string, scenario: SimulationScenario): void {
    this.scripts.set(supplier_order_id, scenario)
  }

  setDefaultScenario(scenario: SimulationScenario): void {
    this.defaultScenario = scenario
  }

  /** How many createOrder calls reached the simulated supplier for this key. */
  sendCount(idempotency_key: string): number {
    return this.sends.get(idempotency_key) ?? 0
  }

  /** How many distinct orders the simulated supplier holds. */
  orderCount(): number {
    return this.byKey.size
  }

  async createOrder(
    req: SupplierOrderRequest,
    opts: { idempotency_key: string; timeout_ms: number }
  ): Promise<SupplierOrderAck> {
    const parsed = supplierOrderRequestSchema.safeParse(req)
    if (!parsed.success) {
      throw new SupplierOrderError(
        "invalid_request",
        "definitely_not_sent",
        false
      )
    }
    const request = parsed.data
    const scenario =
      this.scripts.get(request.supplier_order_id) ?? this.defaultScenario
    if (this.latencyMs > 0)
      await new Promise((r) => setTimeout(r, this.latencyMs))
    if (scenario === "timeout_before_send") {
      throw new SupplierOrderError(
        "timeout_before_send",
        "definitely_not_sent",
        true
      )
    }
    this.sends.set(
      opts.idempotency_key,
      this.sendCount(opts.idempotency_key) + 1
    )
    const existing = this.byKey.get(opts.idempotency_key)
    if (existing) return parseResponse(ackSchema, this.ackOf(existing))
    if (scenario === "reject") {
      throw new SupplierOrderError("supplier_rejected", "rejected", false)
    }
    const stored: StoredOrder = {
      key: opts.idempotency_key,
      request,
      scenario,
      external_order_ref: `sim-${digest(opts.idempotency_key).slice(0, 20)}`,
      accepted_at: this.now().toISOString(),
      cancelled: false,
    }
    this.byKey.set(stored.key, stored)
    this.byRef.set(stored.external_order_ref, stored)
    if (scenario === "timeout_after_accept") {
      throw new SupplierOrderError("timeout_after_send", "maybe_sent", false)
    }
    if (scenario === "invalid_response") {
      return parseResponse(ackSchema, { ok: "yes", order: 42 })
    }
    return parseResponse(ackSchema, this.ackOf(stored))
  }

  async getOrder(ref: {
    external_order_ref?: string
    idempotency_key?: string
  }): Promise<SupplierOrderSnapshot | null> {
    const found =
      (ref.external_order_ref && this.byRef.get(ref.external_order_ref)) ||
      (ref.idempotency_key && this.byKey.get(ref.idempotency_key)) ||
      null
    if (!found) return null
    return parseResponse(snapshotSchema, {
      external_order_ref: found.external_order_ref,
      idempotency_key: found.key,
      status: found.cancelled ? "cancelled" : "accepted",
      confirmed_cost_minor: total(found.request),
      currency: found.request.currency,
    })
  }

  async cancelOrder(ref: {
    external_order_ref: string
  }): Promise<{ outcome: "cancelled" | "refused" | "unknown" }> {
    const found = this.byRef.get(ref.external_order_ref)
    if (!found) return parseResponse(cancelResultSchema, { outcome: "unknown" })
    if (found.scenario === "cancel_refused")
      return parseResponse(cancelResultSchema, { outcome: "refused" })
    found.cancelled = true
    return parseResponse(cancelResultSchema, { outcome: "cancelled" })
  }

  async getFulfilments(ref: {
    external_order_ref: string
  }): Promise<SupplierFulfilment[]> {
    const found = this.byRef.get(ref.external_order_ref)
    if (!found || found.cancelled) return []
    const lines = shippedLines(found)
    if (lines.length === 0) return []
    return [
      parseResponse(fulfilmentSchema, {
        external_shipment_ref: `${found.external_order_ref}-p1`,
        lines,
        carrier_code: "simulation",
        tracking_number: `SIM${digest(found.key).slice(0, 12).toUpperCase()}`,
        tracking_url: null,
        shipped_at: found.accepted_at,
      }),
    ]
  }

  async getTracking(ref: {
    external_order_ref: string
  }): Promise<SupplierTracking[]> {
    const fulfilments = await this.getFulfilments(ref)
    const found = this.byRef.get(ref.external_order_ref)
    return fulfilments.map((f) =>
      parseResponse(trackingSchema, {
        external_shipment_ref: f.external_shipment_ref,
        status: found?.scenario === "lost_parcel" ? "lost" : "in_transit",
        observed_at: found?.accepted_at ?? f.shipped_at,
        raw_code:
          found?.scenario === "lost_parcel" ? "sim.lost" : "sim.in_transit",
        estimated_delivery: null,
      })
    )
  }

  async requestReturn(req: SupplierReturnRequest): Promise<SupplierReturnAck> {
    const found = this.byRef.get(req.external_order_ref)
    return parseResponse(returnAckSchema, {
      external_return_ref: `${req.external_order_ref}-r1`,
      status: found ? "requested" : "refused",
    })
  }

  async getRefundInfo(_ref: {
    external_order_ref: string
  }): Promise<SupplierRefundInfo[]> {
    return []
  }

  private ackOf(o: StoredOrder) {
    return {
      external_order_ref: o.external_order_ref,
      status: "accepted",
      confirmed_cost_minor: total(o.request),
      currency: o.request.currency,
      accepted_at: o.accepted_at,
    }
  }
}

function total(req: SupplierOrderRequest): number {
  return req.lines.reduce((sum, l) => sum + l.expected_cost_minor, 0)
}

function shippedLines(o: StoredOrder) {
  const all = o.request.lines.map((l) => ({
    supplier_variant_ref: l.supplier_variant_ref,
    quantity: l.quantity,
  }))
  if (o.scenario !== "partial_shipment") return all
  const first = all[0]
  const partial = {
    ...first,
    quantity: Math.max(1, Math.floor(first.quantity / 2)),
  }
  if (all.length === 1 && partial.quantity === first.quantity) return []
  return [partial]
}
