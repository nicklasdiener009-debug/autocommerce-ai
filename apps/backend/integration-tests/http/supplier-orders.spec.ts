import { asValue } from "@medusajs/framework/awilix"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../src/lib/ops/governance-port"
import type { RoutingOffer } from "../../src/lib/order-ops/routing"
import {
  SUPPLIER_ORDER_CONNECTORS_KEY,
  singleConnectorRegistry,
} from "../../src/lib/supplier-orders/registry"
import { SimulationSupplierOrderConnector } from "../../src/lib/supplier-orders/simulation"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import { ORDER_OPS_MODULE } from "../../src/modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../src/modules/post-purchase"
import { ORDER_PAYMENT_FACTS_KEY } from "../../src/workflows/post-purchase/sources"
import {
  ORDER_FACTS_KEY,
  ROUTING_OFFERS_KEY,
  type OrderFacts,
} from "../../src/workflows/supplier-orders/sources"

/**
 * Supplier order admin API (commerce-operations.md 4.4, 4.5): the real
 * module, routes and workflow steps with fake ports bound in the app
 * container — governance and exceptions (proving the bound ports are the
 * ones used), order facts and routing offers (synthetic data), and the
 * simulation connector. No real supplier, payment or message.
 */

applyTestEnv()
process.env.SUPPLIER_ORDERS_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/supplier-orders"
const STORE_A = "sc_store_a"
const STORE_B = "sc_store_b"

class FakeGovernance implements GovernancePort {
  decision: "allow" | "deny" | "require_approval" = "allow"
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string; amount_minor?: number }[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    if (this.decision === "allow")
      return { decision: "allow", policy_version: "fake-v1" }
    if (this.decision === "deny")
      return {
        decision: "deny",
        policy_version: "fake-v1",
        reasons: ["paused"],
      }
    return {
      decision: "require_approval",
      policy_version: "fake-v1",
      reasons: ["level_3"],
      approval_request_id: "apr_fake_1",
    }
  }
  async confirm(
    ref: { idempotency_key: string },
    o: { status: string; amount_minor?: number }
  ) {
    this.confirms.push({ key: ref.idempotency_key, ...o })
  }
  async isPaused() {
    return false
  }
}

const facts = (
  order_id: string,
  over: Partial<OrderFacts> = {}
): OrderFacts => ({
  order_id,
  store_id: STORE_A,
  currency: "eur",
  destination_country: "NL",
  lines: [
    { order_line_id: `${order_id}_l1`, variant_id: "var_1", quantity: 2 },
    { order_line_id: `${order_id}_l2`, variant_id: "var_2", quantity: 1 },
  ],
  payment: { verified: true, reason: "captured" },
  ...over,
})

const offer = (
  variant_id: string,
  over: Partial<RoutingOffer> = {}
): RoutingOffer => ({
  variant_id,
  supplier_id: "sup_sim",
  supplier_variant_ref: `SIM-${variant_id}`,
  supplier_active: true,
  link_quarantined: false,
  sellable: "in_stock",
  stock_observed_at: new Date().toISOString(),
  cost_minor: 700,
  cost_currency: "eur",
  approved_cost_minor: 700,
  cost_alert_threshold_bp: 1000,
  ships_to: ["NL", "DE"],
  reliability_bp: null,
  preferred: false,
  ...over,
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const governance = new FakeGovernance()
    const exceptions = new RecordingExceptionPort()
    const orders = new Map<string, OrderFacts>()
    let offers: RoutingOffer[] = []
    let connector = new SimulationSupplierOrderConnector()
    let emitted: string[] = []

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })

    function bind() {
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
      container.register(
        ORDER_FACTS_KEY,
        asValue({ read: async (id: string) => orders.get(id) ?? null })
      )
      // The AG-009-03 supplier gate reads the order; these orders are synthetic,
      // so it gets a source that reports them as open orders without refunds.
      container.register(
        ORDER_PAYMENT_FACTS_KEY,
        asValue({
          read: async (id: string) => {
            const o = orders.get(id)
            return o
              ? {
                  order_id: id,
                  store_id: o.store_id,
                  currency: "eur",
                  status: "pending",
                  canceled_at: null,
                  market: null,
                  delivered_at: null,
                  lines: [],
                  payments: [],
                }
              : null
          },
        })
      )
      container.register(
        ROUTING_OFFERS_KEY,
        asValue({ offersFor: async () => offers })
      )
      container.register(
        SUPPLIER_ORDER_CONNECTORS_KEY,
        asValue(singleConnectorRegistry(connector))
      )
    }

    async function created(order_id: string, over: Partial<OrderFacts> = {}) {
      orders.set(order_id, facts(order_id, over))
      const r = await post("", { store_id: over.store_id ?? STORE_A, order_id })
      expect(r.status).toBe(201)
      return r.data.supplier_orders[0]
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "supplier-orders@example.test" })
      const bearer = (actor_id: string) => ({
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: actor_id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      })
      admin = bearer(user.id)
      ghost = bearer("user_deleted")
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "supplier orders test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const bus = container.resolve(Modules.EVENT_BUS) as any
      const original = bus.emit.bind(bus)
      bus.emit = async (msg: any, ...rest: unknown[]) => {
        for (const m of Array.isArray(msg) ? msg : [msg])
          if (String(m?.name).startsWith("ac.")) emitted.push(m.name)
        return original(msg, ...rest)
      }
    })

    beforeEach(() => {
      governance.decision = "allow"
      governance.calls = []
      governance.confirms = []
      exceptions.opened.length = 0
      orders.clear()
      offers = [offer("var_1"), offer("var_2")]
      connector = new SimulationSupplierOrderConnector()
      emitted = []
      bind()
    })

    describe("auth", () => {
      it("decision routes refuse a secret API key and a deleted user with 403", async () => {
        const so = await created("order_auth")
        const calls: Array<[string, unknown]> = [
          ["", { store_id: STORE_A, order_id: "order_auth" }],
          [`/${so.id}/submit`, { store_id: STORE_A }],
          [`/${so.id}/reconcile`, { store_id: STORE_A }],
          [`/${so.id}/reset`, { store_id: STORE_A }],
          [`/${so.id}/sync`, { store_id: STORE_A }],
          [
            `/${so.id}/shipments`,
            {
              store_id: STORE_A,
              idempotency_key: "auth-1",
              items: [{ supplier_order_item_id: "x", quantity: 1 }],
            },
          ],
          [
            `/${so.id}/shipments/shpm_x/status`,
            { store_id: STORE_A, status: "in_transit" },
          ],
        ]
        for (const [path, body] of calls) {
          for (const h of [apiKey, ghost]) {
            const r = await post(path, body, h)
            expect([path, r.status, r.data.code]).toEqual([
              path,
              403,
              "forbidden",
            ])
          }
        }
        expect(governance.calls).toHaveLength(0)
        expect(connector.orderCount()).toBe(0)
      })

      it("reads are open to admin users and API keys, not to anonymous callers", async () => {
        const so = await created("order_read")
        expect((await get(`?store_id=${STORE_A}`, apiKey)).status).toBe(200)
        expect(
          (await get(`/${so.id}?store_id=${STORE_A}`, apiKey)).status
        ).toBe(200)
        expect((await api.get(`${BASE}?store_id=${STORE_A}`, ok)).status).toBe(
          401
        )
      })
    })

    describe("post-purchase supplier gate", () => {
      it("a pending refund blocks submit with 409, no claim, no governance call and no connector call", async () => {
        const so = await created("order_gate_1")
        await (
          container.resolve(POST_PURCHASE_MODULE) as any
        ).createRefundRequest({
          store_id: STORE_A,
          order_id: "order_gate_1",
          payment: {
            payment_id: "pay_gate",
            provider_id: "pp_system_default",
            provider_payment_ref: "pi_gate",
            currency: "eur",
            captured_minor: 5_000,
            provider_refunded_minor: 0,
          },
          amount_minor: 1_000,
          currency: "eur",
          reason_code: "damaged",
          idempotency_key: "gate-test-1",
          actor: { type: "admin", id: "user_gate" },
        } as never)
        const calls = governance.calls.length
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.status).toBe(409)
        expect(r.data).toMatchObject({ code: "supplier_submission_blocked" })
        expect(governance.calls.length).toBe(calls)
        const trace = await get(
          `/orders/order_gate_1/trace?store_id=${STORE_A}`
        )
        const t = trace.data.trace.supplier_orders[0]
        expect(t.submissions).toEqual([])
        expect(t.status).toBe("draft")
      })
    })

    describe("cancellation during submission (B106-03)", () => {
      it("a customer cancel request parks submit: 409, no claim, no governance call, nothing sent", async () => {
        const so = await created("order_gate_cancel")
        const ops = container.resolve(ORDER_OPS_MODULE) as any
        const actor = { type: "system", id: "customer_self_service" }
        await ops.ensure({
          order_id: "order_gate_cancel",
          store_id: STORE_A,
          actor,
        })
        await ops.transition({
          order_id: "order_gate_cancel",
          store_id: STORE_A,
          expected_from: "received",
          path: ["cancellation_requested"],
          actor,
          reason_code: "customer_cancel:order_token:changed_mind",
        })
        const calls = governance.calls.length
        const send = jest.spyOn(connector, "createOrder")
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.status).toBe(409)
        expect(r.data).toMatchObject({ code: "supplier_submission_blocked" })
        expect(JSON.stringify(r.data)).toContain("cancellation_requested")
        expect(governance.calls.length).toBe(calls)
        expect(send).not.toHaveBeenCalled()
        const trace = await get(
          `/orders/order_gate_cancel/trace?store_id=${STORE_A}`
        )
        const t = trace.data.trace.supplier_orders[0]
        expect(t.submissions).toEqual([])
        expect(t.status).toBe("draft")
      })
    })

    describe("create, submit, trace, ship", () => {
      it("runs the whole simulated path with the bound governance and emits the events", async () => {
        const so = await created("order_1")
        expect(so).toMatchObject({
          status: "draft",
          supplier_id: "sup_sim",
          connector_kind: "simulation",
          expected_cost_minor: 2100,
        })
        const again = await post("", { store_id: STORE_A, order_id: "order_1" })
        expect(again.status).toBe(200)
        expect(again.data.supplier_orders[0].id).toBe(so.id)

        const list = await get(`?store_id=${STORE_A}&order_id=order_1`)
        expect(list.data.count).toBe(1)
        const read = await get(`/${so.id}?store_id=${STORE_A}`)
        expect(read.data.supplier_order.items).toHaveLength(2)

        const sub = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(sub.status).toBe(200)
        expect(sub.data).toMatchObject({
          outcome: "accepted",
          attempt: 1,
          supplier_order: { status: "accepted", confirmed_cost_minor: 2100 },
        })
        expect(governance.calls).toHaveLength(1)
        expect(governance.calls[0]).toMatchObject({
          action: "supplier_order.submit",
          effect_mode: "simulation",
          store_id: STORE_A,
          supplier_id: "sup_sim",
          amount_minor: 2100,
          currency: "eur",
          idempotency_key: `so:${so.id}:attempt:1`,
          actor: { type: "admin" },
          params: {
            supplier_order_id: so.id,
            connector_id: "simulation",
            expected_cost_minor: 2100,
          },
        })
        expect(governance.confirms).toEqual([
          {
            key: `so:${so.id}:attempt:1`,
            status: "succeeded",
            amount_minor: 2100,
          },
        ])
        expect(connector.sendCount(so.idempotency_key)).toBe(1)

        const sync = await post(`/${so.id}/sync`, { store_id: STORE_A })
        expect(sync.status).toBe(200)
        expect(sync.data.supplier_order.status).toBe("shipped")
        expect(sync.data.tracking).toEqual([
          expect.objectContaining({ applied: true }),
        ])
        const again2 = await post(`/${so.id}/sync`, { store_id: STORE_A })
        expect(again2.data.shipments_recorded).toEqual([])

        const trace = await get(`/orders/order_1/trace?store_id=${STORE_A}`)
        expect(trace.status).toBe(200)
        const t = trace.data.trace.supplier_orders[0]
        expect(t.items.map((i: any) => i.order_line_id).sort()).toEqual([
          "order_1_l1",
          "order_1_l2",
        ])
        expect(t.submissions).toEqual([
          expect.objectContaining({ state: "accepted", attempt: 1 }),
        ])
        expect(t.authorizations).toEqual([
          expect.objectContaining({
            decision: "allow",
            governance_key: `so:${so.id}:attempt:1`,
          }),
        ])
        expect(t.shipments).toHaveLength(1)
        expect(t.shipments[0]).toMatchObject({
          connector_kind: "simulation",
          carrier_code: "simulation",
          status: "in_transit",
          source: "supplier",
        })
        expect(t.shipments[0].items).toHaveLength(2)
        const shipmentId = t.shipments[0].id

        const out = await post(`/${so.id}/shipments/${shipmentId}/status`, {
          store_id: STORE_A,
          status: "out_for_delivery",
        })
        expect(out.status).toBe(200)
        const bad = await post(`/${so.id}/shipments/${shipmentId}/status`, {
          store_id: STORE_A,
          status: "pending",
        })
        expect([bad.status, bad.data.code]).toEqual([409, "invalid_transition"])
        const done = await post(`/${so.id}/shipments/${shipmentId}/status`, {
          store_id: STORE_A,
          status: "delivered",
        })
        expect(done.data).toMatchObject({
          applied: true,
          shipment: { status: "delivered" },
        })
        expect(
          (await get(`/${so.id}?store_id=${STORE_A}`)).data.supplier_order
            .status
        ).toBe("delivered")
        for (const type of [
          "ac.supplier_order.created",
          "ac.supplier_order.submitted",
          "ac.supplier_order.accepted",
          "ac.shipment.updated",
          "ac.shipment.delivered",
        ])
          expect(emitted).toContain(type)
      })

      it("parallel submits over HTTP send exactly once", async () => {
        connector = new SimulationSupplierOrderConnector({ latencyMs: 300 })
        bind()
        const so = await created("order_race")
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            post(`/${so.id}/submit`, { store_id: STORE_A })
          )
        )
        const statuses = results.map((r) => r.status).sort()
        expect(statuses).toEqual([200, 409, 409, 409, 409])
        for (const r of results.filter((x) => x.status === 409))
          expect(["claim_conflict", "invalid_state"]).toContain(r.data.code)
        expect(connector.sendCount(so.idempotency_key)).toBe(1)
      })

      it("refuses an unpaid order and a payment that is no longer verified", async () => {
        orders.set(
          "order_unpaid",
          facts("order_unpaid", {
            payment: { verified: false, reason: "not_captured" },
          })
        )
        const r = await post("", {
          store_id: STORE_A,
          order_id: "order_unpaid",
        })
        expect(r.status).toBe(409)
        expect(r.data).toMatchObject({
          code: "payment_not_verified",
          reason: "not_captured",
        })
        const so = await created("order_refunded")
        orders.set(
          "order_refunded",
          facts("order_refunded", {
            payment: { verified: false, reason: "captured_below_total" },
          })
        )
        const s = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect([s.status, s.data.code]).toEqual([409, "payment_not_verified"])
        expect(governance.calls).toHaveLength(0)
        expect(connector.orderCount()).toBe(0)
      })

      it("blocked routing creates nothing and opens no_eligible_supplier", async () => {
        offers = [offer("var_1", { sellable: "unknown" })]
        orders.set("order_blocked", facts("order_blocked"))
        const r = await post("", {
          store_id: STORE_A,
          order_id: "order_blocked",
        })
        expect(r.status).toBe(409)
        expect(r.data.code).toBe("routing_blocked")
        expect(r.data.reasons).toEqual([
          { order_line_id: "order_blocked_l1", code: "stock_unknown" },
          { order_line_id: "order_blocked_l2", code: "no_offer" },
        ])
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "no_eligible_supplier",
            order_id: "order_blocked",
          }),
        ])
        expect(
          (await get(`?store_id=${STORE_A}&order_id=order_blocked`)).data.count
        ).toBe(0)
        orders.set(
          "order_nowhere",
          facts("order_nowhere", { destination_country: null })
        )
        expect(
          (await post("", { store_id: STORE_A, order_id: "order_nowhere" }))
            .data.reasons[0].code
        ).toBe("destination_unknown")
      })
    })

    describe("governance", () => {
      it("deny: 403, blocked_by_policy, governance_denied exception through the bound port, admin reset", async () => {
        governance.decision = "deny"
        const so = await created("order_deny")
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.status).toBe(403)
        expect(r.data).toMatchObject({
          code: "governance_denied",
          reasons: ["paused"],
          supplier_order: { status: "blocked_by_policy" },
        })
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "governance_denied",
            subject_id: so.id,
          }),
        ])
        expect(connector.orderCount()).toBe(0)
        expect(governance.confirms).toEqual([])
        expect(
          (await post(`/${so.id}/submit`, { store_id: STORE_A })).data.code
        ).toBe("blocked_by_policy")
        const reset = await post(`/${so.id}/reset`, { store_id: STORE_A })
        expect(reset.data.supplier_order.status).toBe("draft")
      })

      it("require_approval: 403 with the request id; a retry with the approval is a new attempt", async () => {
        governance.decision = "require_approval"
        const so = await created("order_appr")
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          code: "approval_required",
          approval_request_id: "apr_fake_1",
          supplier_order: { status: "awaiting_approval" },
        })
        governance.decision = "allow"
        const ok2 = await post(`/${so.id}/submit`, {
          store_id: STORE_A,
          approval_id: "apr_fake_1",
        })
        expect(ok2.data).toMatchObject({ outcome: "accepted", attempt: 2 })
        expect(
          governance.calls.map((c) => [c.idempotency_key, c.approval_id])
        ).toEqual([
          [`so:${so.id}:attempt:1`, undefined],
          [`so:${so.id}:attempt:2`, "apr_fake_1"],
        ])
      })

      it("without a bound port, DenyAllGovernance denies", async () => {
        const so = await created("order_noport")
        container.register(GOVERNANCE_PORT_KEY, asValue(null))
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          code: "governance_denied",
          reasons: ["governance_not_configured"],
        })
        expect(connector.orderCount()).toBe(0)
      })
    })

    describe("uncertainty and shipments", () => {
      it("timeout after accept → uncertain → reconcile finds it by key", async () => {
        connector.setDefaultScenario("timeout_after_accept")
        const so = await created("order_unc")
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          outcome: "uncertain",
          supplier_order: { status: "submission_uncertain" },
        })
        expect(governance.confirms).toEqual([
          { key: `so:${so.id}:attempt:1`, status: "uncertain" },
        ])
        expect(
          (await post(`/${so.id}/submit`, { store_id: STORE_A })).data.code
        ).toBe("invalid_state")
        const rec = await post(`/${so.id}/reconcile`, { store_id: STORE_A })
        expect(rec.data).toMatchObject({
          result: "found",
          supplier_order: { status: "accepted" },
        })
        // The reconciled attempt is confirmed to governance as well.
        expect(governance.confirms).toEqual([
          { key: `so:${so.id}:attempt:1`, status: "uncertain" },
          {
            key: `so:${so.id}:attempt:1`,
            status: "succeeded",
            amount_minor: rec.data.supplier_order.confirmed_cost_minor,
          },
        ])
        expect(connector.sendCount(so.idempotency_key)).toBe(1)
        expect(
          (await post(`/${so.id}/reconcile`, { store_id: STORE_A })).data.code
        ).toBe("invalid_state")
      })

      it("partial shipment, then a lost parcel goes to manual intervention", async () => {
        connector.setDefaultScenario("partial_shipment")
        const so = await created("order_part")
        await post(`/${so.id}/submit`, { store_id: STORE_A })
        const s = await post(`/${so.id}/sync`, { store_id: STORE_A })
        expect(s.data.supplier_order.status).toBe("partially_shipped")
        connector.setDefaultScenario("lost_parcel")
        const so2 = await created("order_lost")
        await post(`/${so2.id}/submit`, { store_id: STORE_A })
        const l = await post(`/${so2.id}/sync`, { store_id: STORE_A })
        expect(l.data.supplier_order.status).toBe("manual_intervention")
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "shipment_delayed",
            reason_code: "shipment_lost",
          }),
        ])
      })

      it("an admin-recorded parcel keeps only allow-listed tracking URLs", async () => {
        const so = await created("order_admin_ship")
        await post(`/${so.id}/submit`, { store_id: STORE_A })
        const items = (await get(`/${so.id}?store_id=${STORE_A}`)).data
          .supplier_order.items
        const body = {
          store_id: STORE_A,
          idempotency_key: "parcel-1",
          carrier_code: "postnl",
          tracking_number: "3SABC12345",
          tracking_url: "https://jouw.postnl.nl.evil.example/track",
          items: [{ supplier_order_item_id: items[0].id, quantity: 1 }],
        }
        const r = await post(`/${so.id}/shipments`, body)
        expect(r.status).toBe(201)
        expect(r.data.shipment).toMatchObject({
          source: "admin",
          tracking_url: null,
          tracking_url_rejected: "host_not_allowed",
        })
        expect(r.data.supplier_order.status).toBe("partially_shipped")
        // A repeated entry with the same key returns the first parcel.
        const again = await post(`/${so.id}/shipments`, body)
        expect(again.status).toBe(200)
        expect(again.data.shipment.id).toBe(r.data.shipment.id)
        // The acting admin user is recorded (audit), and a reused key with
        // another parcel is refused.
        expect(r.data.shipment).toMatchObject({ actor_type: "admin" })
        expect(r.data.shipment.actor_id).toMatch(/^user_/)
        const reused = await post(`/${so.id}/shipments`, {
          ...body,
          tracking_number: "3SXYZ99999",
        })
        expect([reused.status, reused.data.code]).toEqual([
          409,
          "idempotency_key_reused",
        ])
        const { idempotency_key: _k, ...withoutKey } = body
        expect((await post(`/${so.id}/shipments`, withoutKey)).status).toBe(400)
        const over = await post(`/${so.id}/shipments`, {
          store_id: STORE_A,
          idempotency_key: "parcel-2",
          items: [{ supplier_order_item_id: items[0].id, quantity: 5 }],
        })
        expect([over.status, over.data.code]).toEqual([
          409,
          "quantity_exceeded",
        ])
      })
    })

    describe("cancel (B111-01)", () => {
      const ledger = async (so_id: string) =>
        (
          await (container.resolve(FINANCE_LEDGER_MODULE) as any).listEntries({
            store_id: STORE_A,
            supplier_order_id: so_id,
          })
        ).entries
          .map((e: any) => [e.kind, e.amount_minor, e.status])
          .sort()
      const accepted = async (order_id: string) => {
        const so = await created(order_id)
        const r = await post(`/${so.id}/submit`, { store_id: STORE_A })
        expect(r.data.supplier_order.status).toBe("accepted")
        return r.data.supplier_order
      }

      it("an accepted purchase is cancelled at the supplier: cancelled, event, cost + equal refund; a repeat changes nothing", async () => {
        const so = await accepted("order_cx1")
        const cost = so.confirmed_cost_minor
        expect(cost).toBeGreaterThan(0)
        const r = await post(`/${so.id}/cancel`, {
          store_id: STORE_A,
          reason_code: "customer_cancel",
        })
        expect([r.status, r.data]).toEqual([
          200,
          expect.objectContaining({
            result: "cancelled",
            supplier_called: true,
            ledger: "recorded",
            supplier_order: expect.objectContaining({ status: "cancelled" }),
          }),
        ])
        expect(emitted).toContain("ac.supplier_order.cancelled")
        // No amount from the supplier: the refund is expected, not confirmed (IR-W2-99 M2).
        expect(await ledger(so.id)).toEqual([
          ["supplier_cost", -cost, "confirmed"],
          ["supplier_refund", cost, "pending"],
        ])
        // The supplier no longer reports fulfilments for it.
        expect(
          (await post(`/${so.id}/sync`, { store_id: STORE_A })).data
            .shipments_recorded
        ).toEqual([])
        const again = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(again.data).toMatchObject({
          result: "cancelled",
          supplier_called: false,
        })
        expect(await ledger(so.id)).toHaveLength(2)
        const trace = await get(`/orders/order_cx1/trace?store_id=${STORE_A}`)
        expect(
          trace.data.trace.supplier_orders[0].transitions.map(
            (t: any) => t.reason_code
          )
        ).toEqual(
          expect.arrayContaining(["customer_cancel", "supplier_cancelled"])
        )
      })

      it("a refused cancel goes back to accepted, opens cancellation_conflict and keeps the cost", async () => {
        connector.setDefaultScenario("cancel_refused")
        const so = await accepted("order_cx2")
        const r = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          result: "refused",
          supplier_order: { status: "accepted" },
        })
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "cancellation_conflict",
            reason_code: "supplier_cancel_refused",
            severity: "high",
          }),
        ])
        expect(await ledger(so.id)).toEqual([
          ["supplier_cost", -so.confirmed_cost_minor, "confirmed"],
        ])
        expect(emitted).not.toContain("ac.supplier_order.cancelled")
      })

      it("no answer parks the order in cancellation_requested; a retry resolves it", async () => {
        const so = await accepted("order_cx3")
        const real = connector.cancelOrder.bind(connector)
        connector.cancelOrder = async () => {
          throw new Error("network down")
        }
        const r = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          result: "parked",
          code: "cancel_failed",
          ledger: "none",
          supplier_order: { status: "cancellation_requested" },
        })
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "cancellation_conflict",
            reason_code: "supplier_cancel_unknown",
          }),
        ])
        // A parked order cannot be submitted or shipped into another state.
        expect(
          (await post(`/${so.id}/submit`, { store_id: STORE_A })).status
        ).toBe(409)
        connector.cancelOrder = real
        const retry = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(retry.data).toMatchObject({
          result: "cancelled",
          supplier_order: { status: "cancelled" },
        })
        expect(await ledger(so.id)).toHaveLength(2)
      })

      it("a parcel recorded while the cancel is parked wins over a later supplier cancel: back to processing, escalated, cost kept", async () => {
        const so = await accepted("order_cx8")
        const real = connector.cancelOrder.bind(connector)
        connector.cancelOrder = async () => ({ outcome: "unknown" as const })
        expect(
          (await post(`/${so.id}/cancel`, { store_id: STORE_A })).data.result
        ).toBe("parked")
        const items = (await get(`/${so.id}?store_id=${STORE_A}`)).data
          .supplier_order.items
        const p = await post(`/${so.id}/shipments`, {
          store_id: STORE_A,
          idempotency_key: "parcel-cx8",
          items: [{ supplier_order_item_id: items[0].id, quantity: 1 }],
        })
        expect(p.status).toBe(201)
        expect(p.data.supplier_order?.status ?? "cancellation_requested").toBe(
          "cancellation_requested"
        )
        connector.cancelOrder = real
        const r = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          result: "conflict",
          supplier_order: { status: "partially_shipped" },
        })
        expect(exceptions.opened).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "cancellation_conflict",
              reason_code: "shipment_after_cancel",
            }),
          ])
        )
        expect(await ledger(so.id)).toEqual([
          ["supplier_cost", -so.confirmed_cost_minor, "confirmed"],
        ])
      })

      it("a supplier-stated refund amount is booked confirmed (IR-W2-99 M2)", async () => {
        const so = await accepted("order_cx9")
        const real = connector.cancelOrder.bind(connector)
        connector.cancelOrder = async (ref) => ({
          ...(await real(ref)),
          refunded_minor: so.confirmed_cost_minor - 100,
        })
        const r = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(r.data.result).toBe("cancelled")
        expect(await ledger(so.id)).toEqual([
          ["supplier_cost", -so.confirmed_cost_minor, "confirmed"],
          ["supplier_refund", so.confirmed_cost_minor - 100, "confirmed"],
        ])
        // A repeat (no amount known) keeps the confirmed booking.
        connector.cancelOrder = real
        const again = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(again.data).toMatchObject({
          result: "cancelled",
          ledger: "recorded",
        })
        expect(await ledger(so.id)).toHaveLength(2)
      })

      it("a parcel on a supplier-cancelled order is stored and escalated (IR-W2-99 M1)", async () => {
        const so = await accepted("order_cx10")
        await post(`/${so.id}/cancel`, { store_id: STORE_A })
        const items = (await get(`/${so.id}?store_id=${STORE_A}`)).data
          .supplier_order.items
        const p = await post(`/${so.id}/shipments`, {
          store_id: STORE_A,
          idempotency_key: "parcel-cx10",
          items: [{ supplier_order_item_id: items[0].id, quantity: 1 }],
        })
        expect(p.status).toBe(201)
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "cancellation_conflict",
            // B143-01 merge: B133-06's shipment_after_cancel (also holds
            // refunds) is the one exception for this case (IR-W2-131).
            reason_code: "shipment_after_cancel",
            severity: "high",
          }),
        ])
        // B136-03 DEC M1: B133-06 holds refunds, never fewer: a recorded parcel
        // on a locally cancelled (never bought) order is escalated too.
        exceptions.opened.length = 0
        const local = await created("order_cx11")
        await post(`/${local.id}/cancel`, { store_id: STORE_A })
        const localItems = (await get(`/${local.id}?store_id=${STORE_A}`)).data
          .supplier_order.items
        await post(`/${local.id}/shipments`, {
          store_id: STORE_A,
          idempotency_key: "parcel-cx11",
          items: [{ supplier_order_item_id: localItems[0].id, quantity: 1 }],
        })
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "cancellation_conflict",
            reason_code: "shipment_after_cancel",
            severity: "high",
          }),
        ])
      })

      it("a cancelled answer after the request was resolved as refused escalates instead of a bare 409 (IR-W2-99 L2)", async () => {
        connector.setDefaultScenario("cancel_refused")
        const so = await accepted("order_cx12")
        await post(`/${so.id}/cancel`, { store_id: STORE_A })
        exceptions.opened.length = 0
        const service = container.resolve("supplier_order") as any
        const r = await service.recordCancelOutcome({
          supplier_order_id: so.id,
          store_id: STORE_A,
          actor: { type: "system", id: "late_caller" },
          outcome: "cancelled",
        })
        expect(r).toMatchObject({
          result: "conflict",
          order: { status: "accepted" },
          exceptions: [
            expect.objectContaining({
              kind: "cancellation_conflict",
              reason_code: "supplier_cancel_answers_disagree",
            }),
          ],
        })
      })

      it("parallel cancels over HTTP cancel once and book the ledger once", async () => {
        const so = await accepted("order_cx4")
        const rs = await Promise.all(
          [1, 2, 3].map(() => post(`/${so.id}/cancel`, { store_id: STORE_A }))
        )
        for (const r of rs) {
          expect(r.status).toBe(200)
          expect(r.data.supplier_order.status).toBe("cancelled")
        }
        expect(await ledger(so.id)).toHaveLength(2)
        const trace = await get(`/orders/order_cx4/trace?store_id=${STORE_A}`)
        expect(
          trace.data.trace.supplier_orders[0].transitions.filter(
            (t: any) => t.to === "cancelled"
          )
        ).toHaveLength(1)
      })

      it("a draft is cancelled locally: no supplier call, no ledger, no later submit", async () => {
        const so = await created("order_cx5")
        const r = await post(`/${so.id}/cancel`, { store_id: STORE_A })
        expect(r.data).toMatchObject({
          result: "cancelled",
          supplier_called: false,
          ledger: "none",
          supplier_order: { status: "cancelled" },
        })
        expect(connector.orderCount()).toBe(0)
        expect(
          (await post(`/${so.id}/submit`, { store_id: STORE_A })).status
        ).toBe(409)
        expect(await ledger(so.id)).toEqual([])
      })

      it("refuses shipped and uncertain orders; isolation, auth and validation", async () => {
        const shipped = await accepted("order_cx6")
        await post(`/${shipped.id}/sync`, { store_id: STORE_A })
        const s = await post(`/${shipped.id}/cancel`, { store_id: STORE_A })
        expect([s.status, s.data.code]).toEqual([
          409,
          "supplier_order_not_cancellable",
        ])
        connector.setDefaultScenario("timeout_after_accept")
        const unc = await created("order_cx7")
        await post(`/${unc.id}/submit`, { store_id: STORE_A })
        const u = await post(`/${unc.id}/cancel`, { store_id: STORE_A })
        expect([u.status, u.data.code]).toEqual([
          409,
          "supplier_order_in_flight",
        ])
        expect(
          (await post(`/${unc.id}/cancel`, { store_id: STORE_B })).status
        ).toBe(404)
        expect(
          (await post(`/${unc.id}/cancel`, { store_id: STORE_A }, apiKey))
            .status
        ).toBe(403)
        expect(
          (
            await post(`/${unc.id}/cancel`, {
              store_id: STORE_A,
              reason_code: "Not A Code",
            })
          ).status
        ).toBe(400)
      })
    })

    describe("store isolation and validation", () => {
      it("store B cannot read or change store A's supplier order", async () => {
        const so = await created("order_iso")
        await post(`/${so.id}/submit`, { store_id: STORE_A })
        const items = (await get(`/${so.id}?store_id=${STORE_A}`)).data
          .supplier_order.items
        expect((await get(`/${so.id}?store_id=${STORE_B}`)).status).toBe(404)
        expect((await get(`?store_id=${STORE_B}`)).data.count).toBe(0)
        expect(
          (await get(`/orders/order_iso/trace?store_id=${STORE_B}`)).status
        ).toBe(404)
        for (const [path, body] of [
          [`/${so.id}/submit`, { store_id: STORE_B }],
          [`/${so.id}/reconcile`, { store_id: STORE_B }],
          [`/${so.id}/reset`, { store_id: STORE_B }],
          [`/${so.id}/sync`, { store_id: STORE_B }],
          [
            `/${so.id}/shipments`,
            {
              store_id: STORE_B,
              idempotency_key: "iso-1",
              items: [{ supplier_order_item_id: items[0].id, quantity: 1 }],
            },
          ],
        ] as const) {
          const r = await post(path, body)
          expect([path, r.status]).toEqual([path, 404])
        }
        const shipped = await post(`/${so.id}/shipments`, {
          store_id: STORE_A,
          idempotency_key: "iso-2",
          items: [{ supplier_order_item_id: items[0].id, quantity: 1 }],
        })
        expect(shipped.status).toBe(201)
        const statusPath = `/${so.id}/shipments/${shipped.data.shipment.id}/status`
        const foreign = await post(statusPath, {
          store_id: STORE_B,
          status: "in_transit",
        })
        expect(foreign.status).toBe(404)
        const trace = (await get(`/orders/order_iso/trace?store_id=${STORE_A}`))
          .data
        expect(JSON.stringify(trace)).not.toContain('"in_transit"')
        // Creating for an order of store A from store B is a 404 as well.
        expect(
          (await post("", { store_id: STORE_B, order_id: "order_iso" })).status
        ).toBe(404)
        expect(
          (await get(`/${so.id}?store_id=${STORE_A}`)).data.supplier_order
            .status
        ).toBe("partially_shipped")
      })

      it("validates input", async () => {
        expect((await get("")).status).toBe(400)
        expect((await get(`?store_id=${STORE_A}&status=nope`)).status).toBe(400)
        expect((await post("", { order_id: "x" })).data.code).toBe(
          "invalid_request"
        )
        expect(
          (await post("", { store_id: STORE_A, order_id: "x", extra: 1 }))
            .status
        ).toBe(400)
        expect(
          (await post("", { store_id: STORE_A, order_id: "missing" })).status
        ).toBe(404)
        expect(
          (await post(`/bad%20id/submit`, { store_id: STORE_A })).status
        ).toBe(404)
        expect(
          (await post(`/suord_missing/submit`, { store_id: STORE_A })).status
        ).toBe(404)
        expect((await get(`/suord_missing/shipments/x/status`)).status).toBe(
          404
        )
      })
    })
  },
})
