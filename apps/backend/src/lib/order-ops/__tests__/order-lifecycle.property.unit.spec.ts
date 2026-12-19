import fc from "fast-check"
import {
  ORDER_OPS,
  REFUND_REQUEST,
  RETURN_REQUEST,
  SHIPMENT,
  SUPPLIER_ORDER,
  type Machine,
  type OrderOpsStatus,
  type RefundStatus,
  type ReturnStatus,
  type ShipmentStatus,
  type SupplierOrderStatus,
} from "../states"
import {
  COMMITTED_REFUND_STATUSES,
  checkRefundAmount,
  refundCapacity,
} from "../../post-purchase/refunds"
import {
  DEAD,
  fulfilmentPath,
  fulfilmentProgress,
  type TraceSupplierOrder,
} from "../../../workflows/order-ops/rules"
import { shipmentCancelConflict } from "../../../modules/supplier-order/service"

/**
 * B133-06: order lifecycle property tests. Random event sequences (pay,
 * cancel, ship, deliver, return, refund, supplier cancel) are driven through
 * the real transition tables, the refund capacity rule and the fulfilment
 * rules. An event the tables refuse leaves the state unchanged (as the
 * services do: InvalidTransitionError, 409). Invariants are checked after
 * every event: no invalid state, no double refund, no lost shipment.
 */

const TOTAL = 10_000 // captured minor units once paid

type Tracked<S extends string> = { status: S; recorded: S | null }

/** One guarded move, with the side-state "back to the recorded state" rule. */
function move<S extends string>(m: Machine<S>, t: Tracked<S>, to: S): boolean {
  try {
    m.assertTransition(t.status, to, { recorded: t.recorded })
  } catch {
    return false
  }
  if (m.resumable[to] && !m.resumable[t.status]) t.recorded = t.status
  else if (!m.resumable[to]) t.recorded = null
  t.status = to
  return true
}

type Parcel = { status: ShipmentStatus; items: { item: string; qty: number }[] }
type SO = Tracked<SupplierOrderStatus> & {
  id: string
  items: { id: string; quantity: number }[]
  parcels: Parcel[]
  conflict: boolean
}
type World = {
  ops: Tracked<OrderOpsStatus>
  captured: number
  everFulfilled: boolean
  sos: SO[]
  refunds: { amount: number; status: RefundStatus }[]
  returns: Tracked<ReturnStatus>[]
}

const EXCLUDED_FOR_PARCEL: SupplierOrderStatus[] = [
  "draft",
  "awaiting_approval",
  "blocked_by_policy",
  "submission_pending",
  "submission_uncertain",
  "rejected",
]
const canMove = (from: SupplierOrderStatus, to: SupplierOrderStatus) =>
  SUPPLIER_ORDER.canTransition(from, to) &&
  !SUPPLIER_ORDER.requiresAdmin(from, to)

/** Mirrors SupplierOrderModuleService.recordShipment_ status handling. */
function recordParcel(so: SO, share: number): void {
  if (EXCLUDED_FOR_PARCEL.includes(so.status)) return
  const sent = new Map<string, number>()
  for (const p of so.parcels)
    for (const i of p.items) sent.set(i.item, (sent.get(i.item) ?? 0) + i.qty)
  const items = so.items
    .map((i) => {
      const left = i.quantity - (sent.get(i.id) ?? 0)
      return {
        item: i.id,
        qty: Math.min(left, Math.max(1, Math.ceil(left * share))),
      }
    })
    .filter((i) => i.qty > 0)
  if (!items.length) return
  so.parcels.push({ status: "pending", items })
  for (const i of items) sent.set(i.item, (sent.get(i.item) ?? 0) + i.qty)
  if (shipmentCancelConflict(so.status)) so.conflict = true
  const full = so.items.every((i) => (sent.get(i.id) ?? 0) >= i.quantity)
  if (full && canMove(so.status, "shipped")) {
    so.status = "shipped"
    so.recorded = null
  } else if (!full) {
    if (so.status === "accepted") so.status = "processing"
    if (
      canMove(so.status, "partially_shipped") &&
      so.status !== "partially_shipped"
    ) {
      so.status = "partially_shipped"
      so.recorded = null
    }
  }
}

const trace = (w: World): TraceSupplierOrder[] =>
  w.sos.map((so) => ({
    id: so.id,
    status: so.status,
    items: so.items,
    shipments: so.parcels.map((p, n) => ({
      id: `${so.id}_p${n}`,
      status: p.status,
      estimated_delivery: null,
      items: p.items.map((i) => ({
        supplier_order_item_id: i.item,
        quantity: i.qty,
      })),
    })),
  }))

const committed = (w: World) =>
  w.refunds
    .filter((r) => COMMITTED_REFUND_STATUSES.includes(r.status))
    .reduce((a, r) => a + r.amount, 0)

type Ev =
  | { k: "ops"; to: OrderOpsStatus }
  | { k: "pay" }
  | { k: "so"; i: number; to: SupplierOrderStatus }
  | { k: "ship"; i: number; share: number }
  | { k: "parcel"; i: number; j: number; to: ShipmentStatus }
  | { k: "refund"; amount: number }
  | { k: "refundTo"; j: number; to: RefundStatus }
  | { k: "return" }
  | { k: "returnTo"; j: number; to: ReturnStatus }
  | { k: "sweep" }
  | { k: "soNext"; i: number }
  | { k: "soCancel"; i: number; confirm: boolean }
  | { k: "cancel"; confirm: boolean }

const ev: fc.Arbitrary<Ev> = fc.oneof(
  fc.record({
    k: fc.constant("ops" as const),
    to: fc.constantFrom(...ORDER_OPS.states),
  }),
  fc.constant({ k: "pay" as const }),
  fc.record({
    k: fc.constant("so" as const),
    i: fc.nat(2),
    to: fc.constantFrom(...SUPPLIER_ORDER.states),
  }),
  fc.record({
    k: fc.constant("ship" as const),
    i: fc.nat(2),
    share: fc.double({ min: 0.1, max: 1, noNaN: true }),
  }),
  fc.record({
    k: fc.constant("parcel" as const),
    i: fc.nat(2),
    j: fc.nat(3),
    to: fc.constantFrom(...SHIPMENT.states),
  }),
  fc.record({
    k: fc.constant("refund" as const),
    amount: fc.integer({ min: -5, max: TOTAL + 5 }),
  }),
  fc.record({
    k: fc.constant("refundTo" as const),
    j: fc.nat(4),
    to: fc.constantFrom(...REFUND_REQUEST.states),
  }),
  fc.constant({ k: "return" as const }),
  fc.record({
    k: fc.constant("returnTo" as const),
    j: fc.nat(2),
    to: fc.constantFrom(...RETURN_REQUEST.states),
  }),
  fc.constant({ k: "sweep" as const }),
  fc.record({ k: fc.constant("soNext" as const), i: fc.nat(2) }),
  fc.record({
    k: fc.constant("soCancel" as const),
    i: fc.nat(2),
    confirm: fc.boolean(),
  }),
  fc.record({ k: fc.constant("cancel" as const), confirm: fc.boolean() })
)

/** Happy path of a supplier order: submit, accept, process. */
const SO_NEXT: Partial<Record<SupplierOrderStatus, SupplierOrderStatus>> = {
  draft: "submission_pending",
  submission_pending: "accepted",
  accepted: "processing",
}
/** Happy path of the order before routing. */
const OPS_NEXT: Partial<Record<OrderOpsStatus, OrderOpsStatus>> = {
  received: "payment_pending",
  payment_verified: "eligibility_pending",
  eligibility_pending: "ready_for_routing",
  ready_for_routing: "routed",
  routed: "in_fulfilment",
}

const PAID_FROM: OrderOpsStatus[] = ["payment_pending"]

function apply(w: World, e: Ev): void {
  switch (e.k) {
    case "ops":
      move(ORDER_OPS, w.ops, e.to)
      break
    case "pay":
      if (
        PAID_FROM.includes(w.ops.status) &&
        move(ORDER_OPS, w.ops, "payment_verified")
      )
        w.captured = TOTAL
      break
    case "so": {
      const so = w.sos[e.i]
      // Admin-only exits stay possible: an admin acts on manual_intervention.
      move(SUPPLIER_ORDER, so, e.to)
      break
    }
    case "ship":
      recordParcel(w.sos[e.i], e.share)
      break
    case "parcel": {
      const p = w.sos[e.i].parcels[e.j]
      if (p && SHIPMENT.canTransition(p.status, e.to)) p.status = e.to
      break
    }
    case "refund": {
      if (w.captured === 0) break
      const cap = refundCapacity({
        captured_minor: w.captured,
        provider_refunded_minor: 0,
        committed_minor: committed(w),
      })
      try {
        checkRefundAmount(e.amount, cap)
      } catch {
        break
      }
      w.refunds.push({ amount: e.amount, status: "requested" })
      break
    }
    case "refundTo": {
      const r = w.refunds[e.j]
      if (!r) break
      if (!REFUND_REQUEST.canTransition(r.status, e.to)) break
      // A row that left the committed set comes back only within capacity
      // (failed -> approved retry excludes its own row; cancelled is terminal).
      // IR-W2-131 L4: the model checks that capacity instead of assuming it.
      if (
        !COMMITTED_REFUND_STATUSES.includes(r.status) &&
        COMMITTED_REFUND_STATUSES.includes(e.to) &&
        committed(w) + r.amount > w.captured
      )
        break
      r.status = e.to
      break
    }
    case "return":
      if (w.returns.length < 3)
        w.returns.push({ status: "requested", recorded: null })
      break
    case "returnTo": {
      const r = w.returns[e.j]
      if (r) move(RETURN_REQUEST, r, e.to)
      break
    }
    case "soNext": {
      const so = w.sos[e.i]
      const to = SO_NEXT[so.status]
      if (to) move(SUPPLIER_ORDER, so, to)
      const o = OPS_NEXT[w.ops.status]
      if (o) move(ORDER_OPS, w.ops, o)
      break
    }
    case "soCancel":
      move(
        SUPPLIER_ORDER,
        w.sos[e.i],
        e.confirm ? "cancelled" : "cancellation_requested"
      )
      break
    case "cancel":
      move(ORDER_OPS, w.ops, e.confirm ? "cancelled" : "cancellation_requested")
      break
    case "sweep": {
      const path = fulfilmentPath(w.ops.status, fulfilmentProgress(trace(w)))
      for (const to of path ?? []) {
        // Every step the rules propose must be a valid table transition.
        expect(move(ORDER_OPS, w.ops, to)).toBe(true)
      }
      break
    }
  }
  if (w.ops.status === "fulfilled") w.everFulfilled = true
}

function world(): World {
  return {
    ops: { status: "received", recorded: null },
    captured: 0,
    everFulfilled: false,
    sos: [0, 1, 2].map((n) => ({
      id: `so_${n}`,
      status: "draft" as SupplierOrderStatus,
      recorded: null,
      items: [
        { id: `so_${n}_a`, quantity: 1 + n },
        { id: `so_${n}_b`, quantity: 2 },
      ],
      parcels: [],
      conflict: false,
    })),
    refunds: [],
    returns: [],
  }
}

function check(w: World, before: World["ops"]["status"]): void {
  // No invalid state.
  expect(ORDER_OPS.states).toContain(w.ops.status)
  for (const so of w.sos) expect(SUPPLIER_ORDER.states).toContain(so.status)
  // Terminal order states are never left.
  if (ORDER_OPS.terminal.includes(before)) expect(w.ops.status).toBe(before)
  // A fulfilled order is never cancelled afterwards.
  if (w.everFulfilled) expect(w.ops.status).not.toBe("cancelled")
  // No double refund: committed and succeeded money stay within the capture.
  expect(committed(w)).toBeLessThanOrEqual(w.captured)
  const succeeded = w.refunds
    .filter((r) => r.status === "succeeded")
    .reduce((a, r) => a + r.amount, 0)
  expect(succeeded).toBeLessThanOrEqual(w.captured)
  // Progress is bounded.
  const p = fulfilmentProgress(trace(w))
  expect(p.delivered).toBeLessThanOrEqual(p.shipped)
  expect(p.shipped).toBeLessThanOrEqual(p.ordered)
  // No lost shipment: a parcel stops counting only when its supplier order is
  // dead, and then an owner exception was raised (or it could never ship).
  for (const so of w.sos)
    if (DEAD.has(so.status) && so.parcels.length > 0)
      expect(so.conflict).toBe(true)
}

describe("order lifecycle properties (B133-06)", () => {
  it("random event sequences never reach an invalid state, double refund or lose a shipment", () => {
    fc.assert(
      fc.property(fc.array(ev, { minLength: 1, maxLength: 80 }), (events) => {
        const w = world()
        for (const e of events) {
          const before = w.ops.status
          apply(w, e)
          check(w, before)
        }
      }),
      { numRuns: 1500 }
    )
  })

  it("a refund that left the committed set never comes back into it except as failed -> approved", () => {
    for (const from of REFUND_REQUEST.states)
      for (const to of REFUND_REQUEST.states) {
        if (!REFUND_REQUEST.canTransition(from, to)) continue
        const leaves =
          COMMITTED_REFUND_STATUSES.includes(from) &&
          !COMMITTED_REFUND_STATUSES.includes(to)
        const enters =
          !COMMITTED_REFUND_STATUSES.includes(from) &&
          COMMITTED_REFUND_STATUSES.includes(to)
        // Only cancellation releases capacity, and nothing re-enters.
        if (leaves) expect(to).toBe("cancelled")
        expect(enters).toBe(false)
      }
  })

  it("a supplier order with a recorded parcel has no cancel edge outside cancellation_requested", () => {
    for (const s of ["partially_shipped", "shipped", "delivered"] as const) {
      expect(SUPPLIER_ORDER.canTransition(s, "cancelled")).toBe(false)
      expect(SUPPLIER_ORDER.canTransition(s, "cancellation_requested")).toBe(
        false
      )
    }
  })

  it("flags a parcel for a supplier order in cancellation_requested or cancelled", () => {
    for (const s of SUPPLIER_ORDER.states)
      expect(shipmentCancelConflict(s)).toBe(
        s === "cancellation_requested" || s === "cancelled"
      )
  })

  it("a terminal state of any machine has no exit", () => {
    for (const m of [
      ORDER_OPS,
      SUPPLIER_ORDER,
      SHIPMENT,
      RETURN_REQUEST,
    ] as Machine<string>[])
      for (const t of m.terminal) expect(m.transitions[t]).toEqual([])
    // refund `failed` is not terminal; succeeded and cancelled are.
    for (const t of REFUND_REQUEST.terminal)
      expect(REFUND_REQUEST.transitions[t]).toEqual([])
  })
})
