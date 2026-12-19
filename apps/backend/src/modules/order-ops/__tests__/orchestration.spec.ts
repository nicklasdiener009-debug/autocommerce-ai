import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import type { OpenExceptionInput } from "../../../lib/ops/exception-port"
import type {
  Authorization,
  AuthorizeRequest,
} from "../../../lib/ops/governance-port"
import type { OrderFacts } from "../../../workflows/supplier-orders/sources"
import type { OrderOpsDeps } from "../../../workflows/order-ops/deps"
import {
  advanceOrder,
  ingestOrder,
  LIMITS,
  onBusinessEvent,
  onManualShipment,
  runOrderOpsSweep,
} from "../../../workflows/order-ops/flows"
import OrderOps from "../models/order-ops"
import OrderOpsJobLease from "../models/order-ops-job-lease"
import OrderOpsNotice from "../models/order-ops-notice"
import OrderOpsProcessedEvent from "../models/order-ops-processed-event"
import OrderOpsTransition from "../models/order-ops-transition"
import OrderOpsModuleService from "../service"

const last = <T>(a: T[]): T => a[a.length - 1]

/**
 * The orchestration (src/workflows/order-ops) against the real order_ops
 * storage, with fakes for everything outside it: order facts, the
 * supplier-order flows (a small in-memory supplier), governance, the
 * exception port and the mail path. Proves idempotent ingestion, the full
 * path to completed, governance stops, bounded waits with exceptions,
 * crash-resume after a dead worker and concurrent sweeps.
 */

jest.setTimeout(180000)
const STORE = "sc_a"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type SO = {
  id: string
  order_id: string
  store_id: string
  supplier_id: string
  generation: number
  status: string
  external_order_ref: string | null
  next_attempt_at: Date | null
  items: { id: string; quantity: number }[]
  shipments: any[]
}

class FakeSupplier {
  orders: SO[] = []
  creates = 0
  submits = 0
  syncs = 0
  mode: "accept" | "deny" | "approval" | "uncertain" | "reject" = "accept"
  routing: "routed" | "blocked" = "routed"
  createError: { code: string } | null = null

  service = {
    listScoped: async (f: { store_id: string; order_id: string }) => ({
      supplier_orders: this.orders.filter(
        (o) => o.order_id === f.order_id && o.store_id === f.store_id
      ),
      count: 0,
    }),
    getTrace: async (order_id: string) => ({
      supplier_orders: this.orders.filter((o) => o.order_id === order_id),
    }),
  }

  async createForOrder(i: { order_id: string; store_id: string }) {
    this.creates++
    if (this.createError)
      throw Object.assign(new Error("refused"), this.createError)
    if (this.routing === "blocked")
      return {
        status: "blocked" as const,
        reasons: [{ order_line_id: "l1", code: "out_of_stock" as const }],
      }
    let so = this.orders.find((o) => o.order_id === i.order_id)
    if (!so) {
      so = {
        id: `suord_${i.order_id}`,
        order_id: i.order_id,
        store_id: i.store_id,
        supplier_id: "sup_sim",
        generation: 1,
        status: "draft",
        external_order_ref: null,
        next_attempt_at: null,
        items: [
          { id: `${i.order_id}_i1`, quantity: 2 },
          { id: `${i.order_id}_i2`, quantity: 1 },
        ],
        shipments: [],
      }
      this.orders.push(so)
    }
    return { status: "routed" as const, supplier_orders: [so], created: true }
  }

  async submit(i: { supplier_order_id: string }) {
    this.submits++
    const so = this.orders.find((o) => o.id === i.supplier_order_id)!
    if (this.mode === "deny") {
      so.status = "blocked_by_policy"
      throw Object.assign(new Error("denied"), { code: "governance_denied" })
    }
    if (this.mode === "approval") {
      so.status = "awaiting_approval"
      throw Object.assign(new Error("approval"), { code: "approval_required" })
    }
    if (this.mode === "uncertain") so.status = "submission_uncertain"
    else if (this.mode === "reject") so.status = "rejected"
    else {
      so.status = "accepted"
      so.external_order_ref = `SIM-${so.id}`
    }
  }

  async sync() {
    this.syncs++
  }

  ship(
    order_id: string,
    parcel: string,
    items: [string, number][],
    status = "in_transit"
  ) {
    const so = this.orders.find((o) => o.order_id === order_id)!
    so.shipments.push({
      id: parcel,
      status,
      estimated_delivery: null,
      carrier_code: "postnl",
      tracking_number: "3SABC1234567",
      tracking_url: null,
      items: items.map(([sfx, quantity]) => ({
        supplier_order_item_id: `${order_id}_${sfx}`,
        quantity,
      })),
    })
  }

  deliverAll(order_id: string) {
    for (const s of this.orders.find((o) => o.order_id === order_id)!.shipments)
      s.status = "delivered"
  }
}

moduleIntegrationTestRunner<OrderOpsModuleService>({
  moduleName: "order_ops",
  resolve: "./src/modules/order-ops",
  moduleModels: [
    OrderOps,
    OrderOpsTransition,
    OrderOpsProcessedEvent,
    OrderOpsNotice,
    OrderOpsJobLease,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    let supplier: FakeSupplier
    let facts: Map<string, OrderFacts>
    let exceptions: OpenExceptionInput[]
    let auths: AuthorizeRequest[]
    let decision: Authorization
    let sends: { template: string; idempotency_key: string }[]
    let now: Date
    let deps: OrderOpsDeps

    const fact = (order_id: string, verified = true): OrderFacts => ({
      order_id,
      store_id: STORE,
      currency: "eur",
      destination_country: "NL",
      lines: [
        { order_line_id: `${order_id}_l1`, variant_id: "var_1", quantity: 2 },
      ],
      payment: { verified, reason: verified ? "captured" : "not_captured" },
    })

    const build = (over: Partial<OrderOpsDeps> = {}): OrderOpsDeps => ({
      store: service,
      facts: { read: async (id: string) => facts.get(id) ?? null },
      supplier: {
        service: supplier.service as any,
        createForOrder: (i) => supplier.createForOrder(i) as any,
        submit: (i) => supplier.submit(i),
        sync: () => supplier.sync(),
      },
      openException: async (i) => {
        if (!exceptions.some((e) => e.dedupe_key === i.dedupe_key))
          exceptions.push(i)
        return true
      },
      governance: {
        authorize: async (r) => {
          auths.push(r)
          return decision
        },
        confirm: async () => undefined,
        isPaused: async () => false,
      },
      mail: {
        effectMode: () => "simulation",
        prepare: async (n) => ({
          kind: "ready",
          to: "buyer@example.test",
          template: `fulfilment-${n.kind.replace("_", "-")}`,
          market: "NL",
          data: { locale: "en", display_id: 1, parcels: [] },
        }),
        send: async (i) => {
          sends.push(i)
        },
        lookup: async () => null,
      },
      recentOrderIds: async () => [],
      log: () => undefined,
      now: () => now,
      config: {
        lease_ms: 60_000,
        notice_lease_ms: 60_000,
        sync_interval_ms: 3_600_000,
        tracking_missing_after_ms: 5 * 86_400_000,
        fulfilment_max_age_ms: 45 * 86_400_000,
        discovery_window_ms: 86_400_000,
      },
      ...over,
    })

    const statusOf = async (order_id: string) =>
      (await service.get(order_id, STORE)).status
    const path = async (order_id: string) =>
      (await service.history(order_id, STORE)).transitions.map((t) => t.to)
    const dueNow = (order_id: string) =>
      sql(`update order_ops set next_attempt_at = now() where order_id = ?`, [
        order_id,
      ])

    beforeEach(() => {
      supplier = new FakeSupplier()
      facts = new Map()
      exceptions = []
      auths = []
      decision = { decision: "allow", policy_version: "fake" }
      sends = []
      now = new Date()
      deps = build()
    })

    it("B167-04: holds a paid order without calling a supplier in outage, uncounted, then submits once it ends", async () => {
      facts.set("order_out1", fact("order_out1"))
      let outage: Date | null = new Date(now.getTime() - 20 * 60_000)
      deps = build({
        supplier: {
          ...build().supplier,
          outage: async (id) => (id === "sup_sim" ? outage : null),
        },
      })
      expect((await ingestOrder(deps, { order_id: "order_out1" })).status).toBe(
        "routed"
      )
      expect(supplier.submits).toBe(0)
      const held = await service.get("order_out1", STORE)
      expect(held.attempts).toBe(0)
      // backoff = half the outage so far (10 min), within 1..15 min
      const wait = held.next_attempt_at!.getTime() - now.getTime()
      expect(wait).toBeGreaterThanOrEqual(10 * 60_000 - 1_000)
      expect(wait).toBeLessThanOrEqual(10 * 60_000 + 1_000)
      for (let i = 0; i < 3; i++) {
        await dueNow("order_out1")
        await advanceOrder(deps, { order_id: "order_out1" })
      }
      expect(supplier.submits).toBe(0)
      expect((await service.get("order_out1", STORE)).attempts).toBe(0)
      outage = null
      await dueNow("order_out1")
      expect(
        (await advanceOrder(deps, { order_id: "order_out1" })).status
      ).toBe("in_fulfilment")
      expect(supplier.submits).toBe(1)
    })

    it("runs a paid order to completed and sends each fulfilment notice exactly once", async () => {
      facts.set("order_h1", fact("order_h1"))
      expect((await ingestOrder(deps, { order_id: "order_h1" })).status).toBe(
        "in_fulfilment"
      )
      expect(await path("order_h1")).toEqual([
        "received",
        "payment_pending",
        "payment_verified",
        "eligibility_pending",
        "ready_for_routing",
        "routed",
        "in_fulfilment",
      ])
      expect(supplier.creates).toBe(1)
      expect(supplier.submits).toBe(1)

      supplier.ship("order_h1", "shpm_1", [["i1", 2]])
      await dueNow("order_h1")
      expect((await advanceOrder(deps, { order_id: "order_h1" })).status).toBe(
        "partially_fulfilled"
      )
      supplier.ship("order_h1", "shpm_2", [["i2", 1]])
      await dueNow("order_h1")
      expect((await advanceOrder(deps, { order_id: "order_h1" })).status).toBe(
        "fulfilled"
      )
      supplier.deliverAll("order_h1")
      await dueNow("order_h1")
      expect((await advanceOrder(deps, { order_id: "order_h1" })).status).toBe(
        "completed"
      )
      expect((await path("order_h1")).slice(-3)).toEqual([
        "partially_fulfilled",
        "fulfilled",
        "completed",
      ])
      expect(sends.map((s) => s.template)).toEqual([
        "fulfilment-partially-shipped",
        "fulfilment-shipped",
        "fulfilment-delivered",
      ])
      expect(auths.map((a) => a.action)).toEqual(
        Array(3).fill("customer_message.send")
      )
      // Repeats change nothing: terminal, notices deduped and sent.
      await advanceOrder(deps, { order_id: "order_h1" })
      await runOrderOpsSweep(deps)
      expect(sends).toHaveLength(3)
      const h = await service.history("order_h1", STORE)
      expect(h.notices.map((n) => n.status)).toEqual(["sent", "sent", "sent"])
      expect(h.order_ops.next_attempt_at).toBeNull()
    })

    it("moves a full shipment through partially_fulfilled to fulfilled in one transaction", async () => {
      facts.set("order_h2", fact("order_h2"))
      await ingestOrder(deps, { order_id: "order_h2" })
      supplier.ship("order_h2", "shpm_a", [
        ["i1", 2],
        ["i2", 1],
      ])
      await dueNow("order_h2")
      await advanceOrder(deps, { order_id: "order_h2" })
      const t = (await service.history("order_h2", STORE)).transitions.slice(-2)
      expect(t.map((x) => x.to)).toEqual(["partially_fulfilled", "fulfilled"])
      expect(t[0].at.getTime()).toBe(t[1].at.getTime())
      expect(sends.map((s) => s.template)).toEqual(["fulfilment-shipped"])
    })

    it("treats duplicate order.placed deliveries as one: one row, one supplier order, one submission", async () => {
      facts.set("order_dup", fact("order_dup"))
      await Promise.all(
        Array.from({ length: 5 }, () =>
          ingestOrder(deps, { order_id: "order_dup" })
        )
      )
      await ingestOrder(deps, { order_id: "order_dup" })
      expect(await statusOf("order_dup")).toBe("in_fulfilment")
      expect(supplier.orders).toHaveLength(1)
      expect(supplier.submits).toBe(1)
      const [{ count }] = await sql(
        `select count(*)::int as count from order_ops_transition where order_id = 'order_dup' and to_status = 'routed'`
      )
      expect(count).toBe(1)
      // A redelivered event with an id is a duplicate in the same transaction as the creation.
      facts.set("order_dup2", fact("order_dup2"))
      expect(
        (await ingestOrder(deps, { order_id: "order_dup2", event_id: "evt_x" }))
          .status
      ).toBe("in_fulfilment")
      expect(
        (await ingestOrder(deps, { order_id: "order_dup2", event_id: "evt_x" }))
          .status
      ).toBe("duplicate")
    })

    it("never verifies payment without Medusa's captured payment and stops polling with an exception", async () => {
      facts.set("order_p1", fact("order_p1", false))
      expect((await ingestOrder(deps, { order_id: "order_p1" })).status).toBe(
        "payment_pending"
      )
      expect(supplier.creates).toBe(0)
      for (let i = 0; i < LIMITS.payment.max; i++) {
        await dueNow("order_p1")
        await advanceOrder(deps, { order_id: "order_p1" })
      }
      const row = await service.get("order_p1", STORE)
      expect(row).toMatchObject({
        status: "payment_pending",
        next_attempt_at: null,
      })
      expect(row.last_reason).toMatch(/retries_exhausted$/)
      expect(exceptions.map((e) => e.kind)).toEqual(["payment_uncertain"])
      // The capture arrives (signed webhook): an admin advance or an event moves it on.
      facts.set("order_p1", fact("order_p1", true))
      expect((await advanceOrder(deps, { order_id: "order_p1" })).status).toBe(
        "in_fulfilment"
      )
      // Unknown orders and orders without a store are skipped.
      expect(await ingestOrder(deps, { order_id: "order_missing" })).toEqual({
        status: "skipped",
        reason: "order_not_found",
      })
      facts.set("order_nostore", { ...fact("order_nostore"), store_id: null })
      expect(await ingestOrder(deps, { order_id: "order_nostore" })).toEqual({
        status: "skipped",
        reason: "no_store",
      })
    })

    it("sends an order without routable lines to manual intervention", async () => {
      facts.set("order_e1", { ...fact("order_e1"), lines: [] })
      expect((await ingestOrder(deps, { order_id: "order_e1" })).status).toBe(
        "manual_intervention"
      )
      expect(exceptions[0]).toMatchObject({
        kind: "no_eligible_supplier",
        reason_code: "no_routable_lines",
      })
    })

    it("retries a blocked routing with backoff, then stops in manual intervention", async () => {
      facts.set("order_r1", fact("order_r1"))
      supplier.routing = "blocked"
      await ingestOrder(deps, { order_id: "order_r1" })
      const row = await service.get("order_r1", STORE)
      expect(row).toMatchObject({
        status: "ready_for_routing",
        attempts: 1,
        last_reason: "routing_blocked:out_of_stock",
      })
      expect(row.next_attempt_at!.getTime() - now.getTime()).toBe(
        LIMITS.routing.base_ms
      )
      for (let i = 1; i < LIMITS.routing.max; i++) {
        await dueNow("order_r1")
        await advanceOrder(deps, { order_id: "order_r1" })
      }
      expect(await statusOf("order_r1")).toBe("manual_intervention")
      expect(supplier.creates).toBe(LIMITS.routing.max)
      // A refused routing (payment no longer verified) waits and opens payment_uncertain.
      facts.set("order_r2", fact("order_r2"))
      supplier.routing = "routed"
      supplier.createError = { code: "payment_not_verified" }
      expect((await ingestOrder(deps, { order_id: "order_r2" })).status).toBe(
        "ready_for_routing"
      )
      expect(last(exceptions)).toMatchObject({
        kind: "payment_uncertain",
        reason_code: "payment_not_verified_at_routing",
      })
      supplier.createError = { code: "routing_input_invalid" }
      await dueNow("order_r2")
      await advanceOrder(deps, { order_id: "order_r2" })
      expect((await service.get("order_r2", STORE)).last_reason).toBe(
        "routing_refused:routing_input_invalid"
      )
    })

    it("moves a manually shipped order (no supplier order) to fulfilled once and never routes it again (B111-03)", async () => {
      const shipped = new Map<string, { ordered: number; shipped: number }>()
      deps = build({ manualShipment: async (id) => shipped.get(id) ?? null })
      facts.set("order_m1", fact("order_m1"))
      supplier.routing = "blocked"
      await ingestOrder(deps, { order_id: "order_m1" })
      expect(await statusOf("order_m1")).toBe("ready_for_routing")
      expect(supplier.creates).toBe(1)

      // Partial manual shipment: leaves routing, no second routing attempt.
      shipped.set("order_m1", { ordered: 2, shipped: 1 })
      expect(
        (
          await onManualShipment(deps, {
            order_id: "order_m1",
            fulfillment_id: "ful_1",
          })
        ).status
      ).toBe("partially_fulfilled")
      expect(supplier.creates).toBe(1)
      // Replay of the same shipment event: duplicate, no change.
      expect(
        (
          await onManualShipment(deps, {
            order_id: "order_m1",
            fulfillment_id: "ful_1",
          })
        ).status
      ).toBe("duplicate")

      shipped.set("order_m1", { ordered: 2, shipped: 2 })
      expect(
        (
          await onManualShipment(deps, {
            order_id: "order_m1",
            fulfillment_id: "ful_2",
          })
        ).status
      ).toBe("fulfilled")
      const h = (await service.history("order_m1", STORE)).transitions
      expect(
        h.slice(-3).map((t) => [t.to, t.reason_code, t.evidence_ref])
      ).toEqual([
        ["in_fulfilment", "manual_partial_shipment", "medusa_shipment"],
        ["partially_fulfilled", "manual_partial_shipment", "medusa_shipment"],
        ["fulfilled", "manual_shipment", "medusa_shipment"],
      ])

      // Later advances: no supplier polling exceptions, no move, fulfilled stays.
      now = new Date(now.getTime() + 60 * 86_400_000)
      await dueNow("order_m1")
      expect((await advanceOrder(deps, { order_id: "order_m1" })).status).toBe(
        "fulfilled"
      )
      expect(
        exceptions.filter(
          (e) => e.kind === "tracking_missing" || e.kind === "shipment_delayed"
        )
      ).toEqual([])
      expect(supplier.creates).toBe(1)
      // Shipped is final for cancellation: a later cancel is refused with 409.
      await expect(
        service.transition({
          order_id: "order_m1",
          expected_from: "fulfilled",
          path: ["cancellation_requested"],
          actor: { type: "admin", id: "user_1" },
          reason_code: "customer_cancel",
        })
      ).rejects.toMatchObject({ status: 409 })
      expect(await statusOf("order_m1")).toBe("fulfilled")
      expect(sends).toEqual([])
    })

    it("keeps an event's wake-up when a worker holding the lease releases with a backoff (IR-W2-97 M1)", async () => {
      facts.set("order_w1", fact("order_w1"))
      supplier.routing = "blocked"
      await ingestOrder(deps, { order_id: "order_w1" })
      // Storage level: event while A holds the lease, then A releases with a 6 h wait.
      await service.acquire({
        order_id: "order_w1",
        owner: "A",
        lease_ms: 60_000,
      })
      expect(
        await service.scheduleFromEvent({
          order_id: "order_w1",
          event_id: "evt_w1",
          consumer: "order_ops",
        })
      ).toEqual({ found: true, duplicate: false })
      const later = new Date(Date.now() + 6 * 3_600_000)
      const rel = await service.release({
        order_id: "order_w1",
        owner: "A",
        wait: {
          reason: "routing_blocked:out_of_stock",
          next_attempt_at: later,
          count: true,
          status: "ready_for_routing",
        },
      })
      expect(rel!.next_attempt_at!.getTime()).toBeLessThanOrEqual(Date.now())
      expect(rel!.attempts).toBe(2)
      // Without an event the backoff stands (the marker was cleared).
      await service.acquire({
        order_id: "order_w1",
        owner: "B",
        lease_ms: 60_000,
      })
      const rel2 = await service.release({
        order_id: "order_w1",
        owner: "B",
        wait: {
          reason: "routing_blocked:out_of_stock",
          next_attempt_at: later,
          count: false,
          status: "ready_for_routing",
        },
      })
      expect(rel2!.next_attempt_at!.getTime()).toBe(later.getTime())
    })

    it("does not lose a manual shipment that lands while routing holds the lease (IR-W2-97 M1)", async () => {
      const shipped = new Map<string, { ordered: number; shipped: number }>()
      let inner: unknown = null
      deps = build({
        manualShipment: async (id) => shipped.get(id) ?? null,
      })
      const base = deps
      deps = {
        ...base,
        supplier: {
          ...base.supplier,
          // The operator ships, and the shipment event arrives, after the
          // routing step read "not shipped" and while it holds the lease.
          createForOrder: async (i) => {
            const r = await base.supplier.createForOrder(i)
            if (i.order_id === "order_w2" && inner === null) {
              shipped.set("order_w2", { ordered: 2, shipped: 2 })
              inner = await onManualShipment(base, {
                order_id: "order_w2",
                fulfillment_id: "ful_w2",
              })
            }
            return r
          },
        },
      }
      facts.set("order_w2", fact("order_w2"))
      supplier.routing = "blocked"
      expect((await ingestOrder(deps, { order_id: "order_w2" })).status).toBe(
        "ready_for_routing"
      )
      expect(inner).toMatchObject({ status: "busy" })
      // Still due now (not pushed to the routing backoff): the sweep moves it.
      const row = await service.get("order_w2", STORE)
      expect(row.next_attempt_at!.getTime()).toBeLessThanOrEqual(Date.now())
      const swept = await runOrderOpsSweep(deps, { limit: 50 })
      expect(swept.advanced).toBeGreaterThanOrEqual(1)
      expect(await statusOf("order_w2")).toBe("fulfilled")
      expect(supplier.creates).toBe(1)
    })

    it("ships a manual order in one go straight from ready_for_routing, and ignores orders with supplier orders (B111-03)", async () => {
      const shipped = new Map<string, { ordered: number; shipped: number }>()
      deps = build({ manualShipment: async (id) => shipped.get(id) ?? null })
      facts.set("order_m2", fact("order_m2"))
      supplier.routing = "blocked"
      await ingestOrder(deps, { order_id: "order_m2" })
      shipped.set("order_m2", { ordered: 2, shipped: 2 })
      expect(
        (
          await onManualShipment(deps, {
            order_id: "order_m2",
            fulfillment_id: "ful_3",
          })
        ).status
      ).toBe("fulfilled")
      // Not shipped yet: routing proceeds as before.
      facts.set("order_m3", fact("order_m3"))
      shipped.set("order_m3", { ordered: 2, shipped: 0 })
      supplier.routing = "routed"
      expect((await ingestOrder(deps, { order_id: "order_m3" })).status).toBe(
        "in_fulfilment"
      )
      // Supplier-routed order with a Medusa shipment: supplier path still owns it.
      shipped.set("order_m3", { ordered: 2, shipped: 2 })
      expect(
        (
          await onManualShipment(deps, {
            order_id: "order_m3",
            fulfillment_id: "ful_4",
          })
        ).status
      ).toBe("in_fulfilment")
      // Unknown order: ignored.
      expect(
        (
          await onManualShipment(deps, {
            order_id: "order_none",
            fulfillment_id: "ful_5",
          })
        ).status
      ).toBe("ignored")
    })

    it("stops at blocked_by_policy on a governance deny and resumes only through an admin", async () => {
      facts.set("order_g1", fact("order_g1"))
      supplier.mode = "deny"
      expect((await ingestOrder(deps, { order_id: "order_g1" })).status).toBe(
        "blocked_by_policy"
      )
      const row = await service.get("order_g1", STORE)
      expect(row).toMatchObject({
        recorded_status: "routed",
        next_attempt_at: null,
      })
      expect(await service.listDue({ limit: 500 })).not.toContain("order_g1")
      // The admin fixes the cause (governance) and resets the supplier order, then resumes.
      supplier.mode = "accept"
      supplier.orders[0].status = "draft"
      await service.transition({
        order_id: "order_g1",
        expected_from: "blocked_by_policy",
        path: ["routed"],
        actor: { type: "admin", id: "user_1" },
        reason_code: "resumed_by_admin",
      })
      expect((await advanceOrder(deps, { order_id: "order_g1" })).status).toBe(
        "in_fulfilment"
      )
    })

    it("waits for an approval without polling and is woken by the supplier-order event once", async () => {
      facts.set("order_a1", fact("order_a1"))
      supplier.mode = "approval"
      const r = await ingestOrder(deps, { order_id: "order_a1" })
      expect(r).toEqual({
        status: "routed",
        reason: "supplier_order_awaiting_approval",
      })
      expect((await service.get("order_a1", STORE)).next_attempt_at).toBeNull()
      // An admin submits with the approval (supplier-orders route); the accepted event arrives twice.
      supplier.orders[0].status = "accepted"
      supplier.orders[0].external_order_ref = "SIM-1"
      const event = {
        event_id: "01JEVT0001",
        type: "ac.supplier_order.accepted",
        version: 1 as const,
        occurred_at: new Date().toISOString(),
        source: "supplier_order",
        store_id: STORE,
        correlation_id: "order_a1",
        idempotency_key: "so:x:v1",
        entity: {
          order_id: "order_a1",
          supplier_order_id: supplier.orders[0].id,
        },
        payload: {},
      }
      expect((await onBusinessEvent(deps, event)).status).toBe("in_fulfilment")
      expect(await onBusinessEvent(deps, event)).toEqual({
        status: "duplicate",
        reason: null,
      })
      expect(
        await onBusinessEvent(deps, { ...event, type: "ac.other.thing" })
      ).toEqual({ status: "ignored", reason: "event_type" })
      expect(
        await onBusinessEvent(deps, {
          ...event,
          event_id: "01JEVT0002",
          entity: { order_id: "order_none" },
        })
      ).toEqual({
        status: "ignored",
        reason: "no_order_ops",
      })
      expect(
        await onBusinessEvent(deps, { ...event, event_id: 7 as never })
      ).toEqual({ status: "ignored", reason: "event_shape" })
    })

    it("waits on an uncertain submission with a bounded retry and never submits it again", async () => {
      facts.set("order_u1", fact("order_u1"))
      supplier.mode = "uncertain"
      await ingestOrder(deps, { order_id: "order_u1" })
      for (let i = 0; i < LIMITS.uncertain.max; i++) {
        await dueNow("order_u1")
        await advanceOrder(deps, { order_id: "order_u1" })
      }
      const row = await service.get("order_u1", STORE)
      expect(row).toMatchObject({ status: "routed", next_attempt_at: null })
      expect(supplier.submits).toBe(1)
    })

    it("stops in manual intervention when a supplier order is rejected and not replaced", async () => {
      facts.set("order_x1", fact("order_x1"))
      supplier.mode = "reject"
      expect((await ingestOrder(deps, { order_id: "order_x1" })).status).toBe(
        "manual_intervention"
      )
      expect(
        last((await service.history("order_x1", STORE)).transitions)
      ).toMatchObject({
        reason_code: "supplier_order_rejected",
        evidence_ref: "suord_order_x1",
      })
    })

    it("resumes after a worker dies between steps, without repeating a step", async () => {
      facts.set("order_k1", fact("order_k1"))
      await service.ensure({
        order_id: "order_k1",
        store_id: STORE,
        actor: { type: "system", id: "t" },
      })
      // The worker dies right after committing the routed transition: its lease is never released.
      let died = false
      const dying = build({
        config: { ...deps.config, lease_ms: 400 },
        store: new Proxy(service, {
          get(target, prop) {
            const v = (target as any)[prop]
            if (prop === "transition")
              return async (i: any) => {
                const r = await v.call(target, i)
                if (r.status === "routed") {
                  died = true
                  throw Object.assign(new Error("SIGKILL"), { fatal: true })
                }
                return r
              }
            if (prop === "release")
              return async (i: any) => {
                if (died) throw new Error("process gone")
                return v.call(target, i)
              }
            return typeof v === "function" ? v.bind(target) : v
          },
        }) as OrderOpsModuleService,
      })
      await expect(
        advanceOrder(dying, { order_id: "order_k1" })
      ).rejects.toThrow("process gone")
      expect(await statusOf("order_k1")).toBe("routed")
      expect(supplier.creates).toBe(1)
      // While the dead worker's lease runs, nobody else touches the order.
      expect((await advanceOrder(deps, { order_id: "order_k1" })).status).toBe(
        "busy"
      )
      await sleep(500)
      expect((await runOrderOpsSweep(deps)).advanced).toBeGreaterThanOrEqual(1)
      expect(await statusOf("order_k1")).toBe("in_fulfilment")
      expect(supplier.creates).toBe(1)
      expect(supplier.submits).toBe(1)
      const to = await path("order_k1")
      expect(to.filter((s) => s === "routed")).toHaveLength(1)
    })

    it("renews the lease before every further step and stops when it was lost", async () => {
      facts.set("order_k2", fact("order_k2"))
      await service.ensure({
        order_id: "order_k2",
        store_id: STORE,
        actor: { type: "system", id: "t" },
      })
      const renewals: number[] = []
      const logs: unknown[][] = []
      let calls = 0
      const slow = build({
        log: (...a) => logs.push(a),
        store: new Proxy(service, {
          get(target, prop) {
            const v = (target as any)[prop]
            if (prop === "acquire")
              return async (i: any) => {
                calls++
                // A second worker takes the order before the third step.
                if (calls === 3)
                  await sql(
                    `update order_ops set lease_owner = 'other', lease_until = now() + interval '1 minute' where order_id = 'order_k2'`
                  )
                const r = await v.call(target, i)
                if (calls > 1) renewals.push(r ? 1 : 0)
                return r
              }
            return typeof v === "function" ? v.bind(target) : v
          },
        }) as OrderOpsModuleService,
      })
      expect(await advanceOrder(slow, { order_id: "order_k2" })).toEqual({
        status: "busy",
        reason: "lease_lost",
      })
      // One successful renewal (step 2), then the real acquire refuses.
      expect(renewals).toEqual([1, 0])
      expect(logs.map((l) => l[1])).toContain("lease.lost")
      // The other worker's lease is untouched.
      const [row] = await sql(
        `select lease_owner from order_ops where order_id = 'order_k2'`
      )
      expect(row.lease_owner).toBe("other")
    })

    it("counts an unexpected step failure, backs off and keeps the order", async () => {
      facts.set("order_f1", fact("order_f1"))
      const broken = build({
        supplier: {
          ...deps.supplier,
          createForOrder: async () => {
            throw new Error("boom")
          },
        },
      })
      expect(await ingestOrder(broken, { order_id: "order_f1" })).toEqual({
        status: "ready_for_routing",
        reason: "step_failed",
      })
      expect((await service.get("order_f1", STORE)).attempts).toBe(1)
    })

    it("lets concurrent sweeps advance every order exactly once and send each notice once", async () => {
      const ids = ["order_c1", "order_c2", "order_c3", "order_c4", "order_c5"]
      for (const id of ids) {
        facts.set(id, fact(id))
        await service.ensure({
          order_id: id,
          store_id: STORE,
          actor: { type: "system", id: "t" },
        })
      }
      const results = await Promise.all([
        runOrderOpsSweep(deps, { limit: 50 }),
        runOrderOpsSweep(deps, { limit: 50 }),
        runOrderOpsSweep(deps, { limit: 50 }),
      ])
      expect(
        results.reduce((n, r) => n + r.advanced + r.busy, 0)
      ).toBeGreaterThanOrEqual(ids.length)
      for (const id of ids) {
        expect(await statusOf(id)).toBe("in_fulfilment")
        const to = await path(id)
        expect(new Set(to).size).toBe(to.length)
      }
      expect(supplier.submits).toBe(ids.length)
      for (const id of ids)
        supplier.ship(
          id,
          `shpm_${id}`,
          [
            ["i1", 2],
            ["i2", 1],
          ],
          "delivered"
        )
      for (const id of ids) await dueNow(id)
      await Promise.all([
        runOrderOpsSweep(deps, { limit: 50 }),
        runOrderOpsSweep(deps, { limit: 50 }),
      ])
      for (const id of ids) expect(await statusOf(id)).toBe("completed")
      expect(sends.map((s) => s.template).sort()).toEqual(
        Array(ids.length).fill("fulfilment-delivered")
      )
      expect(new Set(sends.map((s) => s.idempotency_key)).size).toBe(ids.length)
    })

    it("waits for a supplier backoff, logs failed syncs and exception ports, and handles a missing supplier order", async () => {
      const logs: unknown[][] = []
      const logged = build({
        log: (...a: unknown[]) => logs.push(a),
        openException: async () => false,
      })
      // Supplier backoff: the submission is refused with retry_backoff until next_attempt_at.
      facts.set("order_b1", fact("order_b1"))
      const later = new Date(now.getTime() + 90_000)
      logged.supplier.submit = async (i) => {
        const so = supplier.orders.find((o) => o.id === i.supplier_order_id)!
        so.status = "submission_pending"
        so.next_attempt_at = later
        throw Object.assign(new Error("backoff"), { code: "retry_backoff" })
      }
      expect(await ingestOrder(logged, { order_id: "order_b1" })).toEqual({
        status: "routed",
        reason: "supplier_order_backoff",
      })
      expect(
        (await service.get("order_b1", STORE)).next_attempt_at!.getTime()
      ).toBe(later.getTime())
      // Not due yet: no second submission attempt.
      await dueNow("order_b1")
      expect(
        await advanceOrder(logged, { order_id: "order_b1" })
      ).toMatchObject({ reason: "supplier_order_backoff" })
      // Any other refusal is a bounded, counted wait.
      logged.supplier.submit = async () => {
        throw Object.assign(new Error("x"), { code: "claim_conflict" })
      }
      supplier.orders.find((o) => o.order_id === "order_b1")!.next_attempt_at =
        null
      await dueNow("order_b1")
      expect(
        await advanceOrder(logged, { order_id: "order_b1" })
      ).toMatchObject({
        reason: "submission_refused:claim_conflict",
      })
      // A failing sync is logged and the order keeps polling; a failed exception port is logged.
      facts.set("order_b2", fact("order_b2"))
      await ingestOrder(deps, { order_id: "order_b2" })
      logged.supplier.sync = async () => {
        throw Object.assign(new Error("x"), { code: "connector_unavailable" })
      }
      now = new Date(Date.now() + 6 * 86_400_000)
      await dueNow("order_b2")
      expect(await advanceOrder(logged, { order_id: "order_b2" })).toEqual({
        status: "in_fulfilment",
        reason: "awaiting_shipment_updates",
      })
      expect(logs.map((l) => l[1])).toEqual(
        expect.arrayContaining([
          "shipment.sync_failed",
          "exception.open_failed",
        ])
      )
      // routed without any supplier order (data repaired by hand): counted wait.
      await service.ensure({
        order_id: "order_b3",
        store_id: STORE,
        actor: { type: "system", id: "t" },
      })
      await service.transition({
        order_id: "order_b3",
        expected_from: "received",
        path: [
          "payment_pending",
          "payment_verified",
          "eligibility_pending",
          "ready_for_routing",
        ],
        actor: { type: "system", id: "t" },
        reason_code: "test",
      })
      await service.transition({
        order_id: "order_b3",
        expected_from: "ready_for_routing",
        path: ["routed"],
        actor: { type: "system", id: "t" },
        reason_code: "test",
      })
      expect(await advanceOrder(deps, { order_id: "order_b3" })).toMatchObject({
        status: "routed",
        reason: "no_supplier_orders",
      })
      expect(await advanceOrder(deps, { order_id: "order_nope" })).toEqual({
        status: "busy",
        reason: null,
      })
    })

    it("discovers paid orders whose event was lost", async () => {
      facts.set("order_lost", fact("order_lost"))
      const r = await runOrderOpsSweep(
        build({ recentOrderIds: async () => ["order_lost", "order_unknown"] })
      )
      expect(r.discovered).toBe(1)
      expect(await statusOf("order_lost")).toBe("in_fulfilment")
    })

    it("pages through the whole discovery window, so a burst never hides an older lost order", async () => {
      // 1,100 orders in the window; all but one already have a row, and the
      // lost one is on the third page (oldest first).
      await sql(
        `insert into order_ops (id, order_id, store_id, status, status_changed_at, next_attempt_at)
         select 'ordops_k' || g, 'order_k' || lpad(g::text, 4, '0'), 'sc_a', 'completed', now(), null
         from generate_series(1, 1100) g where g <> 1050`
      )
      const window = Array.from(
        { length: 1100 },
        (_, i) => `order_k${String(i + 1).padStart(4, "0")}`
      )
      facts.set("order_k1050", fact("order_k1050"))
      const pages: { skip: number; take: number }[] = []
      const r = await runOrderOpsSweep(
        build({
          recentOrderIds: async (_since, page) => {
            pages.push(page)
            return window.slice(page.skip, page.skip + page.take)
          },
        })
      )
      expect(pages).toEqual([
        { skip: 0, take: 500 },
        { skip: 500, take: 500 },
        { skip: 1000, take: 500 },
      ])
      expect(r.discovered).toBe(1)
      expect(await statusOf("order_k1050")).toBe("in_fulfilment")
    })

    it("stops discovery at the per-run limit and at the page cap", async () => {
      const pages: number[] = []
      const logs: unknown[][] = []
      // Five paid orders among unknown ids: the limit bounds the real ingests
      // of one run, and skipped (unknown) ids do not use it up.
      for (const i of [3, 5, 7, 9, 11])
        facts.set(`order_x${i}`, fact(`order_x${i}`))
      const r = await runOrderOpsSweep(
        build({
          recentOrderIds: async (_since, page) => {
            pages.push(page.skip)
            return Array.from(
              { length: page.take },
              (_, i) => `order_x${page.skip + i}`
            )
          },
          log: (...a) => logs.push(a),
        }),
        { limit: 3 }
      )
      expect(r.discovered).toBe(3)
      expect(pages).toEqual([0])
      expect(await statusOf("order_x7")).toBe("in_fulfilment")
      expect(await service.missingOrderIds(["order_x9"])).toEqual(["order_x9"])
      // With nothing missing, the scan stops at the page cap and says so.
      const known = build({
        recentOrderIds: async () =>
          Array.from({ length: 500 }, () => "order_k0001"),
        log: (...a) => logs.push(a),
      })
      await sql(
        `insert into order_ops (id, order_id, store_id, status, status_changed_at, next_attempt_at)
         values ('ordops_kk', 'order_k0001', 'sc_a', 'completed', now(), null)`
      )
      await runOrderOpsSweep(known)
      expect(logs.map((l) => l[1])).toContain("discovery.window_truncated")
    })

    it("an uncertain supplier order that stays unreconciled stops polling with a visible exception (B127-03)", async () => {
      supplier.mode = "uncertain"
      facts.set("order_u9", fact("order_u9"))
      await ingestOrder(deps, { order_id: "order_u9" })
      expect(supplier.submits).toBe(1)
      for (let i = 0; i < LIMITS.uncertain.max; i++) {
        await dueNow("order_u9")
        await advanceOrder(deps, { order_id: "order_u9" })
      }
      const row = await service.get("order_u9", STORE)
      expect(row.next_attempt_at).toBeNull()
      expect(row.last_reason).toBe("supplier_order_uncertain:retries_exhausted")
      expect(exceptions).toEqual([
        expect.objectContaining({
          kind: "supplier_submission_uncertain",
          reason_code: "supplier_order_uncertain_unresolved",
          order_id: "order_u9",
        }),
      ])
      // An uncertain order is never sent again.
      expect(supplier.submits).toBe(1)
    })

    it("a submission refused until the bounded retries run out opens a visible exception (B127-03)", async () => {
      facts.set("order_r9", fact("order_r9"))
      const refusing = build({
        supplier: {
          ...deps.supplier,
          submit: async () => {
            throw Object.assign(new Error("x"), {
              code: "connector_unavailable",
            })
          },
        },
      })
      await ingestOrder(refusing, { order_id: "order_r9" })
      for (let i = 0; i < LIMITS.submission.max; i++) {
        await dueNow("order_r9")
        await advanceOrder(refusing, { order_id: "order_r9" })
      }
      const row = await service.get("order_r9", STORE)
      expect(row.next_attempt_at).toBeNull()
      expect(row.last_reason).toMatch(/retries_exhausted$/)
      expect(exceptions).toEqual([
        expect.objectContaining({
          kind: "supplier_submission_uncertain",
          reason_code: "supplier_submission_retries_exhausted",
          order_id: "order_r9",
        }),
      ])
    })

    it("opens delay and missing-tracking exceptions and stops polling an overdue fulfilment", async () => {
      facts.set("order_s1", fact("order_s1"))
      await ingestOrder(deps, { order_id: "order_s1" })
      now = new Date(Date.now() + 6 * 86_400_000)
      await dueNow("order_s1")
      await advanceOrder(deps, { order_id: "order_s1" })
      expect(exceptions.map((e) => e.kind)).toContain("tracking_missing")
      supplier.ship("order_s1", "shpm_late", [["i1", 1]])
      supplier.orders[0].shipments[0].estimated_delivery = new Date(
        Date.now() + 86_400_000
      ).toISOString()
      await dueNow("order_s1")
      await advanceOrder(deps, { order_id: "order_s1" })
      expect(
        exceptions.find((e) => e.kind === "shipment_delayed")
      ).toMatchObject({
        subject_id: "shpm_late",
        reason_code: "estimate_passed",
      })
      expect(
        (await service.history("order_s1", STORE)).notices
          .map((n) => n.kind)
          .sort()
      ).toEqual(["delayed", "partially_shipped"])
      now = new Date(Date.now() + 50 * 86_400_000)
      await dueNow("order_s1")
      expect(await advanceOrder(deps, { order_id: "order_s1" })).toEqual({
        status: "partially_fulfilled",
        reason: "fulfilment_overdue",
      })
      expect((await service.get("order_s1", STORE)).next_attempt_at).toBeNull()
      // A lost parcel puts the supplier order in manual intervention: the order follows.
      facts.set("order_s2", fact("order_s2"))
      await ingestOrder(deps, { order_id: "order_s2" })
      supplier.orders.find((o) => o.order_id === "order_s2")!.status =
        "manual_intervention"
      await dueNow("order_s2")
      expect((await advanceOrder(deps, { order_id: "order_s2" })).status).toBe(
        "manual_intervention"
      )
    })
  },
})
