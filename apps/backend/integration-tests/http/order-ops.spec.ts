import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV, waitFor } from "../helpers"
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
import { ORDER_OPS_STATUSES } from "../../src/lib/order-ops/states"
import type { RoutingOffer } from "../../src/lib/order-ops/routing"
import {
  SUPPLIER_ORDER_CONNECTORS_KEY,
  singleConnectorRegistry,
} from "../../src/lib/supplier-orders/registry"
import { SimulationSupplierOrderConnector } from "../../src/lib/supplier-orders/simulation"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"
import { ORDER_OPS_MODULE } from "../../src/modules/order-ops"
import type OrderOpsModuleService from "../../src/modules/order-ops/service"
import { SUPPLIER_ORDER_MODULE } from "../../src/modules/supplier-order"
import type SupplierOrderModuleService from "../../src/modules/supplier-order/service"
import orderPlaced from "../../src/subscribers/order-ops-order-placed"
import {
  orderOfFulfillment,
  orderOpsDeps,
} from "../../src/workflows/order-ops/deps"
import {
  onManualShipment,
  runOrderOpsSweep,
} from "../../src/workflows/order-ops/flows"
import {
  orderOpsSweepJob,
  supplierOrderSweepJob,
} from "../../src/workflows/order-ops/jobs"
import {
  ORDER_FACTS_KEY,
  ROUTING_OFFERS_KEY,
  type OrderFacts,
} from "../../src/workflows/supplier-orders/sources"

/**
 * Order operations (AG-009-04, commerce-operations.md 4.1, 4.4, 4.8, 2.4)
 * through the real app: order_ops and supplier_order modules, the
 * order.placed and supplier-event subscribers, the sweep jobs, the admin
 * routes, and the real mail path (Medusa Notification module → ac-email
 * provider, memory transport). Fakes: governance and exception ports (to
 * prove the bound ones are used), order facts (payment verdict), routing
 * offers, and the simulation supplier connector. Synthetic data only; no
 * real supplier, payment or message.
 */

applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
process.env.ORDER_OPS_ADMIN_RATE_LIMIT = "10000"
process.env.SUPPLIER_ORDERS_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/order-ops"

class FakeGovernance implements GovernancePort {
  decisions: Record<string, Authorization["decision"]> = {}
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string }[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    const d = this.decisions[req.action] ?? "allow"
    if (d === "allow") return { decision: "allow", policy_version: "fake-v1" }
    if (d === "deny")
      return {
        decision: "deny",
        policy_version: "fake-v1",
        reasons: ["level_0"],
      }
    return {
      decision: "require_approval",
      policy_version: "fake-v1",
      reasons: ["level_3"],
      approval_request_id: "apr_fake_1",
    }
  }
  async confirm(ref: { idempotency_key: string }, o: { status: string }) {
    this.confirms.push({ key: ref.idempotency_key, status: o.status })
  }
  async isPaused() {
    return false
  }
  of(action: string) {
    return this.calls.filter((c) => c.action === action)
  }
}

const offer = (variant_id: string): RoutingOffer => ({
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
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let STORE_A: string
    let STORE_B: string
    const ok = { validateStatus: () => true }
    const governance = new FakeGovernance()
    const exceptions = new RecordingExceptionPort()
    const facts = new Map<string, OrderFacts>()
    let connector = new SimulationSupplierOrderConnector()
    let emitted: string[] = []

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })
    const opsService = () =>
      container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
    const soService = () =>
      container.resolve<SupplierOrderModuleService>(SUPPLIER_ORDER_MODULE)
    const fulfilmentMails = () =>
      memoryOutbox.filter((m) => m.template.startsWith("fulfilment-"))

    function bind() {
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
      container.register(
        ORDER_FACTS_KEY,
        asValue({ read: async (id: string) => facts.get(id) ?? null })
      )
      container.register(
        ROUTING_OFFERS_KEY,
        asValue({ offersFor: async () => [offer("var_1"), offer("var_2")] })
      )
      container.register(
        SUPPLIER_ORDER_CONNECTORS_KEY,
        asValue(singleConnectorRegistry(connector))
      )
    }

    /** A real Medusa order (recipient and display id come from Medusa) plus its fake payment verdict. */
    async function paidOrder(store = STORE_A, verified = true) {
      const order = (await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: store,
        email: "buyer@example.test",
        shipping_address: { country_code: "de" },
        items: [{ title: "Synthetic mug", quantity: 2, unit_price: 10 }],
      } as any)) as unknown as { id: string; display_id: number }
      facts.set(order.id, {
        order_id: order.id,
        store_id: store,
        currency: "eur",
        destination_country: "DE",
        lines: [
          { order_line_id: `${order.id}_l1`, variant_id: "var_1", quantity: 2 },
          { order_line_id: `${order.id}_l2`, variant_id: "var_2", quantity: 1 },
        ],
        payment: { verified, reason: verified ? "captured" : "not_captured" },
      })
      return order
    }

    const status = async (order_id: string, store = STORE_A) =>
      (await get(`/${order_id}?store_id=${store}`)).data.order_ops?.status

    beforeAll(async () => {
      container = getContainer()
      const channels = container.resolve(Modules.SALES_CHANNEL)
      STORE_A = (
        await channels.createSalesChannels({ name: "Order ops store A" })
      ).id
      STORE_B = (
        await channels.createSalesChannels({ name: "Order ops store B" })
      ).id
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "order-ops@example.test" })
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
        title: "order ops test agent key",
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
      governance.decisions = {}
      governance.calls = []
      governance.confirms = []
      exceptions.opened.length = 0
      connector = new SimulationSupplierOrderConnector()
      emitted = []
      resetOutbox()
      bind()
    })

    describe("auth and store scope", () => {
      it("action routes refuse a secret API key and a deleted user with 403; reads need a signed-in caller", async () => {
        const order = await paidOrder(STORE_A, false)
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        for (const path of [
          `/${order.id}/advance`,
          `/${order.id}/resume`,
          `/notices/ordntc_x/send`,
        ])
          for (const h of [apiKey, ghost]) {
            const r = await post(path, { store_id: STORE_A }, h)
            expect([path, r.status, r.data.code]).toEqual([
              path,
              403,
              "forbidden",
            ])
          }
        expect((await get(`?store_id=${STORE_A}`, apiKey)).status).toBe(200)
        expect(
          (await get(`/${order.id}?store_id=${STORE_A}`, apiKey)).status
        ).toBe(200)
        expect((await api.get(`${BASE}?store_id=${STORE_A}`, ok)).status).toBe(
          401
        )
        const st = await get(`/status?store_id=${STORE_A}`, apiKey)
        expect(st.status).toBe(200)
        expect(st.data.store_id).toBe(STORE_A)
        expect(st.data.total).toBeGreaterThanOrEqual(1)
        expect(Object.keys(st.data.by_status).sort()).toEqual(
          [...ORDER_OPS_STATUSES].sort()
        )
        expect((await get(`/status?store_id=sc_missing`)).status).toBe(404)
        expect(
          (await api.get(`${BASE}/status?store_id=${STORE_A}`, ok)).status
        ).toBe(401)
      })

      it("answers 404 for an unknown store and for store A's order from store B; 400 for bad input", async () => {
        const order = await paidOrder(STORE_A, false)
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect((await get(`?store_id=sc_missing`)).data.code).toBe(
          "store_not_found"
        )
        expect((await get(`/${order.id}?store_id=${STORE_B}`)).status).toBe(404)
        const adv = await post(`/${order.id}/advance`, { store_id: STORE_B })
        expect([adv.status, adv.data.code]).toEqual([404, "not_found"])
        expect(
          (await get(`?store_id=${STORE_B}`)).data.order_ops.map(
            (r: any) => r.order_id
          )
        ).not.toContain(order.id)
        expect((await get(`?store_id=${STORE_A}&status=nope`)).status).toBe(400)
        expect(
          (await post(`/${order.id}/advance`, { store_id: STORE_A, extra: 1 }))
            .status
        ).toBe(400)
        expect((await get(`/bad%20id?store_id=${STORE_A}`)).status).toBe(404)
      })
    })

    describe("paid order to completed", () => {
      it("moves a manually shipped order without a supplier offer to fulfilled from Medusa's shipped quantities (B111-03, F-06)", async () => {
        container.register(
          ROUTING_OFFERS_KEY,
          asValue({ offersFor: async () => [] })
        )
        const order = await paidOrder()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("ready_for_routing")
        const orders = container.resolve(Modules.ORDER) as any
        const {
          items: [item],
        } = (await orders.retrieveOrder(order.id, {
          relations: ["items"],
        })) as { items: { id: string }[] }
        const ship = async (quantity: number) => {
          await orders.registerFulfillment({
            order_id: order.id,
            items: [{ id: item.id, quantity }],
          })
          await orders.registerShipment({
            order_id: order.id,
            items: [{ id: item.id, quantity }],
          })
        }
        await ship(1)
        const deps = orderOpsDeps(container)
        expect(await deps.manualShipment!(order.id)).toEqual({
          ordered: 2,
          shipped: 1,
        })
        expect(
          (
            await onManualShipment(deps, {
              order_id: order.id,
              fulfillment_id: "ful_manual_1",
            })
          ).status
        ).toBe("partially_fulfilled")
        await ship(1)
        expect(
          (
            await onManualShipment(deps, {
              order_id: order.id,
              fulfillment_id: "ful_manual_2",
            })
          ).status
        ).toBe("fulfilled")
        // No supplier order was ever created; a later cancel request is refused (409).
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(supplier_orders).toHaveLength(0)
        await expect(
          container
            .resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
            .transition({
              order_id: order.id,
              expected_from: "fulfilled",
              path: ["cancellation_requested"],
              actor: { type: "admin", id: "user_x" },
              reason_code: "customer_cancel",
            })
        ).rejects.toMatchObject({ status: 409 })
        expect(await status(order.id)).toBe("fulfilled")
        // A fulfilment that belongs to no order (a return's, or unknown) is ignored.
        expect(
          await orderOfFulfillment(
            container.resolve(ContainerRegistrationKeys.QUERY),
            "ful_unknown"
          )
        ).toBeNull()
      })

      it("resumes a shipped order stuck in manual_intervention through the admin resume route (B115-03)", async () => {
        container.register(
          ROUTING_OFFERS_KEY,
          asValue({ offersFor: async () => [] })
        )
        const order = await paidOrder()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("ready_for_routing")
        // Routing retries ran out before the operator shipped by hand.
        const ops = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
        await ops.transition({
          order_id: order.id,
          expected_from: "ready_for_routing",
          path: ["manual_intervention"],
          actor: { type: "system", id: "order_ops" },
          reason_code: "routing_blocked",
        })
        const orders = container.resolve(Modules.ORDER) as any
        const {
          items: [item],
        } = (await orders.retrieveOrder(order.id, {
          relations: ["items"],
        })) as { items: { id: string }[] }
        await orders.registerFulfillment({
          order_id: order.id,
          items: [{ id: item.id, quantity: 2 }],
        })
        await orders.registerShipment({
          order_id: order.id,
          items: [{ id: item.id, quantity: 2 }],
        })
        // The shipment event does not move a manual_intervention order.
        await onManualShipment(orderOpsDeps(container), {
          order_id: order.id,
          fulfillment_id: "ful_manual_mi",
        })
        expect(await status(order.id)).toBe("manual_intervention")
        // A straight move to in_fulfilment is refused (back to the recorded state only).
        await expect(
          ops.transition({
            order_id: order.id,
            expected_from: "manual_intervention",
            path: ["in_fulfilment"],
            actor: { type: "admin", id: "user_x" },
            reason_code: "manual_fix",
          })
        ).rejects.toMatchObject({ status: 409 })
        // The existing resume returns it to ready_for_routing; the advance sees the shipment.
        const r = await post(`/${order.id}/resume`, { store_id: STORE_A })
        expect(r.status).toBe(200)
        expect(r.data.order_ops.status).toBe("fulfilled")
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(supplier_orders).toHaveLength(0)
      })

      it("handles duplicate order.placed deliveries once, ships, delivers and mails each notice once", async () => {
        const order = await paidOrder()
        // Duplicate webhook deliveries: the subscriber runs several times, concurrently.
        await Promise.all(
          Array.from({ length: 4 }, () =>
            orderPlaced({ event: { data: { id: order.id } }, container } as any)
          )
        )
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        // One pass: routed, submitted, accepted, and the simulation's parcel synced at once.
        expect(await status(order.id)).toBe("fulfilled")
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(supplier_orders).toHaveLength(1)
        expect(connector.sendCount(supplier_orders[0].idempotency_key)).toBe(1)
        expect(governance.of("supplier_order.submit")).toHaveLength(1)
        expect(governance.of("supplier_order.submit")[0]).toMatchObject({
          effect_mode: "simulation",
          actor: { type: "system", id: "order_ops" },
        })

        // The simulation shipped every line in one parcel: one "shipped" mail.
        const adv = await post(`/${order.id}/advance`, { store_id: STORE_A })
        expect(adv.status).toBe(200)
        expect(adv.data.order_ops.status).toBe("fulfilled")
        expect(fulfilmentMails().map((m) => m.template)).toEqual([
          "fulfilment-shipped",
        ])
        const mail = fulfilmentMails()[0]
        expect(mail.to).toBe("buyer@example.test")
        expect(mail.subject).toBe(
          `[TEST] Deine Bestellung #${order.display_id} wurde versandt`
        )
        expect(mail.text).toContain("SIM")
        const notify = governance.of("customer_message.send")
        expect(notify).toHaveLength(1)
        expect(notify[0]).toMatchObject({
          effect_mode: "simulation",
          market: "de",
          store_id: STORE_A,
        })
        expect(JSON.stringify(notify[0])).not.toContain("buyer@")

        // The carrier reports delivery (admin records it): the event wakes the order.
        const trace = await soService().getTrace(order.id, STORE_A)
        const so = trace.supplier_orders[0]
        for (const next of ["out_for_delivery", "delivered"]) {
          const r = await api.post(
            `/admin/ac/supplier-orders/${so.id}/shipments/${so.shipments[0].id}/status`,
            { store_id: STORE_A, status: next },
            { ...ok, ...admin }
          )
          expect([next, r.status]).toEqual([next, 200])
        }
        expect(emitted).toContain("ac.shipment.delivered")
        await waitFor(async () => (await status(order.id)) === "completed")
        await waitFor(async () => fulfilmentMails().length === 2)
        expect(fulfilmentMails().map((m) => m.template)).toEqual([
          "fulfilment-shipped",
          "fulfilment-delivered",
        ])

        // Sweeps and repeats send nothing more.
        await runOrderOpsSweep(orderOpsDeps(container), { limit: 50 })
        await post(`/${order.id}/advance`, { store_id: STORE_A })
        expect(fulfilmentMails()).toHaveLength(2)
        const h = (await get(`/${order.id}?store_id=${STORE_A}`)).data
        expect(h.transitions.map((t: any) => t.to)).toEqual([
          "received",
          "payment_pending",
          "payment_verified",
          "eligibility_pending",
          "ready_for_routing",
          "routed",
          "in_fulfilment",
          "partially_fulfilled",
          "fulfilled",
          "completed",
        ])
        expect(
          h.notices.map((n: any) => [n.kind, n.status, n.effect_mode])
        ).toEqual([
          ["shipped", "sent", "simulation"],
          ["delivered", "sent", "simulation"],
        ])
        expect(exceptions.opened).toEqual([])
      })

      it("stops a risky order at risk_review before routing and opens one risk_review exception", async () => {
        const saved = process.env.POST_PURCHASE_RISK_RULES
        process.env.POST_PURCHASE_RISK_RULES = JSON.stringify({
          high_value_minor: { eur: 1 },
          velocity_max_orders: 3,
          failed_payments_max: 3,
          review_score: 30,
        })
        try {
          const order = await paidOrder(STORE_A, true)
          await orderPlaced({
            event: { data: { id: order.id } },
            container,
          } as any)
          await post(`/${order.id}/advance`, { store_id: STORE_A })
          expect(await status(order.id)).toBe("risk_review")
          await runOrderOpsSweep(orderOpsDeps(container), { limit: 50 })
          expect(await status(order.id)).toBe("risk_review")
          expect(
            (
              await soService().listScoped({
                store_id: STORE_A,
                order_id: order.id,
              })
            ).count
          ).toBe(0)
          expect(
            exceptions.opened.filter((e: any) => e.kind === "risk_review")
          ).toHaveLength(1)
        } finally {
          if (saved === undefined) delete process.env.POST_PURCHASE_RISK_RULES
          else process.env.POST_PURCHASE_RISK_RULES = saved
        }
      })

      it("B135-03: a held order is released only through an approved order.risk_release approval", async () => {
        const saved = process.env.POST_PURCHASE_RISK_RULES
        process.env.POST_PURCHASE_RISK_RULES = JSON.stringify({
          high_value_minor: { eur: 1 },
          velocity_max_orders: 3,
          failed_payments_max: 3,
          review_score: 30,
        })
        governance.decisions["order.risk_release"] = "require_approval"
        try {
          const order = await paidOrder(STORE_A, true)
          await orderPlaced({
            event: { data: { id: order.id } },
            container,
          } as any)
          await post(`/${order.id}/advance`, { store_id: STORE_A })
          expect(await status(order.id)).toBe("risk_review")
          // The hold requested the owner approval as the system actor.
          const held = governance.of("order.risk_release")
          expect(held).toHaveLength(1)
          expect(held[0]).toMatchObject({
            actor: { type: "system" },
            resource: { type: "order", id: order.id },
            effect_mode: "live",
          })
          const exc = exceptions.opened.find(
            (e: any) => e.kind === "risk_review" && e.order_id === order.id
          ) as any
          expect(exc.evidence.approval_request_id).toBe("apr_fake_1")
          // Without an approved approval nothing changes.
          const refused = await post(`/${order.id}/risk-release`, {
            store_id: STORE_A,
          })
          expect([refused.status, refused.data.code]).toEqual([
            403,
            "approval_required",
          ])
          expect(refused.data.approval_request_id).toBe("apr_fake_1")
          expect(await status(order.id)).toBe("risk_review")
          // Strict body and store isolation.
          expect(
            (
              await post(`/${order.id}/risk-release`, {
                store_id: STORE_A,
                force: true,
              })
            ).status
          ).toBe(400)
          // Approved: the order leaves risk_review and continues.
          governance.decisions["order.risk_release"] = "allow"
          const ok = await post(`/${order.id}/risk-release`, {
            store_id: STORE_A,
            approval_id: "apr_fake_1",
          })
          expect(ok.status).toBe(200)
          expect(ok.data.order_ops.status).not.toBe("risk_review")
          const last = governance.of("order.risk_release").pop()!
          expect(last).toMatchObject({
            actor: { type: "admin" },
            approval_id: "apr_fake_1",
            params: { rule_version: "risk-v2" },
          })
          expect(last.params.assessment_id).toEqual(
            held[0].params.assessment_id
          )
          // Not held any more: a second release is refused.
          const again = await post(`/${order.id}/risk-release`, {
            store_id: STORE_A,
            approval_id: "apr_fake_1",
          })
          expect([again.status, again.data.code]).toEqual([
            409,
            "invalid_state",
          ])
        } finally {
          delete governance.decisions["order.risk_release"]
          if (saved === undefined) delete process.env.POST_PURCHASE_RISK_RULES
          else process.env.POST_PURCHASE_RISK_RULES = saved
        }
      })

      it("waits for a verified payment and never routes before it", async () => {
        const order = await paidOrder(STORE_A, false)
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("payment_pending")
        expect(
          (
            await soService().listScoped({
              store_id: STORE_A,
              order_id: order.id,
            })
          ).count
        ).toBe(0)
        facts.get(order.id)!.payment = { verified: true, reason: "captured" }
        const r = await post(`/${order.id}/advance`, { store_id: STORE_A })
        expect(r.data.order_ops.status).toBe("fulfilled")
      })
    })

    describe("governance", () => {
      it("sends a notice only on allow; an admin requeues a denied one, never a sent one", async () => {
        governance.decisions["customer_message.send"] = "deny"
        const order = await paidOrder()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        await post(`/${order.id}/advance`, { store_id: STORE_A })
        expect(fulfilmentMails()).toHaveLength(0)
        const [notice] = (await get(`/${order.id}?store_id=${STORE_A}`)).data
          .notices
        expect(notice).toMatchObject({
          kind: "shipped",
          status: "denied",
          last_reason: "level_0",
        })
        governance.decisions["customer_message.send"] = "allow"
        const send = await post(`/notices/${notice.id}/send`, {
          store_id: STORE_A,
        })
        expect(send.status).toBe(200)
        expect(send.data).toMatchObject({
          result: "sent",
          notice: { status: "sent" },
        })
        expect(fulfilmentMails()).toHaveLength(1)
        const again = await post(`/notices/${notice.id}/send`, {
          store_id: STORE_A,
        })
        expect([again.status, again.data.code]).toEqual([409, "invalid_state"])
        expect(
          (await post(`/notices/${notice.id}/send`, { store_id: STORE_B }))
            .status
        ).toBe(404)
        expect(fulfilmentMails()).toHaveLength(1)
      })

      it("a supplier ack above the authorised cost is recorded, opens price_changed and stops the order once; resume accepts it (IR-W2-92 M2)", async () => {
        class OverchargingConnector extends SimulationSupplierOrderConnector {
          async createOrder(
            ...a: Parameters<SimulationSupplierOrderConnector["createOrder"]>
          ) {
            const ack = await super.createOrder(...a)
            return {
              ...ack,
              confirmed_cost_minor: ack.confirmed_cost_minor + 1,
            }
          }
        }
        connector = new OverchargingConnector()
        bind()
        const order = await paidOrder()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("manual_intervention")
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        const so = supplier_orders[0]
        expect(so.status).toBe("accepted")
        expect(so.confirmed_cost_minor).toBe(so.expected_cost_minor + 1)
        const opened = exceptions.opened.filter(
          (e) => e.reason_code === "supplier_cost_over_authorized"
        )
        expect(opened).toHaveLength(1)
        expect(opened[0]).toMatchObject({
          kind: "price_changed",
          severity: "high",
          subject_id: so.id,
        })
        const h1 = (await get(`/${order.id}?store_id=${STORE_A}`)).data
          .transitions as { reason_code: string; evidence_ref: string | null }[]
        expect(
          h1.filter((t) => t.reason_code === "supplier_cost_over_authorized")
        ).toEqual([expect.objectContaining({ evidence_ref: so.id })])
        // The admin reviewed the cost and resumes: no second stop.
        const r = await post(`/${order.id}/resume`, { store_id: STORE_A })
        expect(r.data.order_ops.status).toBe("fulfilled")
        expect(connector.sendCount(so.idempotency_key)).toBe(1)
      })

      it("stops at blocked_by_policy when governance denies the submission; resume needs the cause fixed", async () => {
        governance.decisions["supplier_order.submit"] = "deny"
        const order = await paidOrder()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("blocked_by_policy")
        expect(exceptions.opened.map((e) => e.kind)).toContain(
          "governance_denied"
        )
        // Resuming without fixing the cause stops again.
        const r1 = await post(`/${order.id}/resume`, { store_id: STORE_A })
        expect(r1.data.order_ops.status).toBe("blocked_by_policy")
        // The admin resets the supplier order and governance now allows.
        governance.decisions["supplier_order.submit"] = "allow"
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        await api.post(
          `/admin/ac/supplier-orders/${supplier_orders[0].id}/reset`,
          { store_id: STORE_A },
          { ...ok, ...admin }
        )
        const r2 = await post(`/${order.id}/resume`, { store_id: STORE_A })
        expect(r2.data.order_ops.status).toBe("fulfilled")
        // Only the resume itself is the admin's; the steps after it are the system's.
        const h = (await get(`/${order.id}?store_id=${STORE_A}`)).data
          .transitions as { reason_code: string; actor_type: string }[]
        const resumed = h.filter((t) => t.reason_code === "resumed_by_admin")
        expect(resumed.length).toBeGreaterThanOrEqual(2)
        expect(resumed.every((t) => t.actor_type === "admin")).toBe(true)
        expect(
          h
            .filter((t) => t.reason_code !== "resumed_by_admin")
            .every((t) => t.actor_type === "system")
        ).toBe(true)
        const r3 = await post(`/${order.id}/resume`, { store_id: STORE_A })
        expect([r3.status, r3.data.code]).toEqual([409, "invalid_state"])
      })
    })

    describe("cancel decision (AG-016-03)", () => {
      const sys = { type: "system" as const, id: "self_service" }
      const decide = (
        order_id: string,
        b: Record<string, unknown>,
        h = admin
      ) =>
        post(
          `/${order_id}/cancel-decision`,
          { store_id: STORE_A, reason_code: "customer_request", ...b },
          h
        )

      async function requested(capture?: number, refund?: number) {
        const order = await paidOrder(STORE_A, false)
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        const row = await opsService().get(order.id, STORE_A)
        await opsService().transition({
          order_id: order.id,
          store_id: STORE_A,
          expected_from: row.status,
          path: ["cancellation_requested"],
          actor: sys,
          reason_code: "customer_cancel:email:changed_mind",
        })
        if (capture !== undefined) {
          const payments = container.resolve(Modules.PAYMENT)
          const [pc] = await payments.createPaymentCollections([
            { currency_code: "eur", amount: capture },
          ])
          await container.resolve(ContainerRegistrationKeys.LINK).create({
            [Modules.ORDER]: { order_id: order.id },
            [Modules.PAYMENT]: { payment_collection_id: pc.id },
          })
          const session = await payments.createPaymentSession(pc.id, {
            provider_id: "pp_system_default",
            amount: capture,
            currency_code: "eur",
            data: {},
          })
          const payment = (await payments.authorizePaymentSession(
            session.id,
            {}
          ))!
          await payments.capturePayment({
            payment_id: payment.id,
            amount: capture,
          })
          if (refund)
            await payments.refundPayment({
              payment_id: payment.id,
              amount: refund,
            })
        }
        return { order, recorded: row.status }
      }

      it("lists cancellation requests and approves an unpaid one through governance order.cancel", async () => {
        const { order } = await requested()
        const list = await get(
          `?store_id=${STORE_A}&status=cancellation_requested&limit=100`
        )
        expect(
          list.data.order_ops.map((o: { order_id: string }) => o.order_id)
        ).toContain(order.id)
        const r = await decide(order.id, { decision: "approve" })
        expect([r.status, r.data.order_ops?.status]).toEqual([200, "cancelled"])
        expect(governance.calls[governance.calls.length - 1]).toMatchObject({
          action: "order.cancel",
          resource: { type: "order", id: order.id },
        })
        const again = await decide(order.id, { decision: "approve" })
        expect([again.status, again.data.code]).toEqual([409, "invalid_state"])
      })

      it("refuses to approve a paid order with unrefunded capture (409 refund_required, exception, no governance call)", async () => {
        const { order } = await requested(25)
        const calls = governance.calls.length
        const r = await decide(order.id, { decision: "approve" })
        expect([r.status, r.data.code]).toEqual([409, "refund_required"])
        expect(await status(order.id)).toBe("cancellation_requested")
        expect(governance.calls.length).toBe(calls)
        expect(exceptions.opened.map((e) => e.kind)).toContain(
          "cancellation_conflict"
        )
      })

      it("approves once the capture is fully refunded", async () => {
        const { order } = await requested(25, 25)
        const r = await decide(order.id, { decision: "approve" })
        expect([r.status, r.data.order_ops?.status]).toEqual([200, "cancelled"])
      })

      it("needs approval, or is denied, by governance; the order stays requested", async () => {
        const { order } = await requested()
        governance.decisions["order.cancel"] = "require_approval"
        const needs = await decide(order.id, { decision: "approve" })
        expect([needs.status, needs.data.code]).toEqual([
          403,
          "approval_required",
        ])
        governance.decisions["order.cancel"] = "deny"
        const denied = await decide(order.id, { decision: "approve" })
        expect([denied.status, denied.data.code]).toEqual([
          403,
          "governance_denied",
        ])
        expect(await status(order.id)).toBe("cancellation_requested")
      })

      it("refuses to approve while a supplier order is accepted (409 supplier_order_live, no governance call); decline still works (IR-W2-92 M1)", async () => {
        // The supplier accepts but nothing ships yet: order_ops in_fulfilment.
        class NoShipConnector extends SimulationSupplierOrderConnector {
          async getFulfilments() {
            return []
          }
        }
        connector = new NoShipConnector()
        bind()
        const order = await paidOrder()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("in_fulfilment")
        const row = await opsService().get(order.id, STORE_A)
        await opsService().transition({
          order_id: order.id,
          store_id: STORE_A,
          expected_from: row.status,
          path: ["cancellation_requested"],
          actor: sys,
          reason_code: "customer_cancel:email:changed_mind",
        })
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(supplier_orders[0].status).toBe("accepted")
        const calls = governance.calls.length
        const r = await decide(order.id, { decision: "approve" })
        expect([r.status, r.data.code]).toEqual([409, "supplier_order_live"])
        expect(r.data).toMatchObject({
          supplier_order_id: supplier_orders[0].id,
          supplier_order_status: "accepted",
        })
        expect(governance.calls.length).toBe(calls)
        expect(await status(order.id)).toBe("cancellation_requested")
        // Declining still works: the order goes back to fulfilment.
        const d = await decide(order.id, { decision: "decline" })
        expect([d.status, d.data.order_ops.status]).toEqual([
          200,
          "in_fulfilment",
        ])
      })

      it("decline returns the order to its recorded state; API key, unknown store and bad body are refused", async () => {
        const { order, recorded } = await requested()
        expect(
          (await decide(order.id, { decision: "decline" }, apiKey)).status
        ).toBe(403)
        expect(
          (await decide(order.id, { decision: "decline", store_id: "sc_nope" }))
            .status
        ).toBe(404)
        expect((await decide(order.id, { decision: "x" })).status).toBe(400)
        const r = await decide(order.id, {
          decision: "decline",
          reason_code: "outside_policy",
        })
        expect(r.status).toBe(200)
        expect(r.data.order_ops.status).not.toBe("cancellation_requested")
        expect(["cancelled"]).not.toContain(r.data.order_ops.status)
        expect(typeof recorded).toBe("string")
      })
    })

    describe("crash-resume and concurrency", () => {
      it("resumes an order whose worker died holding the lease, once the lease expires", async () => {
        const order = await paidOrder()
        // The row exists and a worker took the order, then died (never releases).
        await opsService().ensure({
          order_id: order.id,
          store_id: STORE_A,
          actor: { type: "system", id: "t" },
        })
        expect(
          await opsService().acquire({
            order_id: order.id,
            owner: "dead_worker",
            lease_ms: 300,
          })
        ).not.toBeNull()
        await orderPlaced({
          event: { data: { id: order.id } },
          container,
        } as any)
        expect(await status(order.id)).toBe("received")
        const busy = await post(`/${order.id}/advance`, { store_id: STORE_A })
        expect([busy.status, busy.data.code]).toEqual([409, "busy"])
        await new Promise((r) => setTimeout(r, 400))
        await orderOpsSweepJob(container, 50)
        expect(await status(order.id)).toBe("fulfilled")
        const { supplier_orders } = await soService().listScoped({
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(connector.sendCount(supplier_orders[0].idempotency_key)).toBe(1)
      })

      it("runs one sweep job at a time and concurrent sweeps change each order once", async () => {
        const orders = [
          await paidOrder(STORE_A, false),
          await paidOrder(STORE_A, false),
          await paidOrder(STORE_A, false),
        ]
        for (const o of orders)
          await orderPlaced({ event: { data: { id: o.id } }, container } as any)
        for (const o of orders)
          facts.get(o.id)!.payment = { verified: true, reason: "captured" }
        const ops = opsService() as any
        for (const o of orders)
          await ops.transition({
            order_id: o.id,
            expected_from: "payment_pending",
            path: ["payment_verified"],
            actor: { type: "system", id: "t" },
            reason_code: "test",
          })
        const jobs = await Promise.all([
          orderOpsSweepJob(container, 50),
          orderOpsSweepJob(container, 50),
        ])
        expect(jobs).toContain("locked")
        const deps = orderOpsDeps(container)
        await Promise.all([
          runOrderOpsSweep(deps, { limit: 50 }),
          runOrderOpsSweep(deps, { limit: 50 }),
        ])
        for (const o of orders) {
          expect(await status(o.id)).toBe("fulfilled")
          const { supplier_orders } = await soService().listScoped({
            store_id: STORE_A,
            order_id: o.id,
          })
          expect(supplier_orders).toHaveLength(1)
          expect(connector.sendCount(supplier_orders[0].idempotency_key)).toBe(
            1
          )
          const to = (
            await get(`/${o.id}?store_id=${STORE_A}`)
          ).data.transitions.map((t: any) => t.to)
          expect(new Set(to).size).toBe(to.length)
        }
        expect(fulfilmentMails()).toHaveLength(orders.length)
      })
    })

    describe("supplier-order sweep job", () => {
      it("moves an expired claim to uncertain without sending and retries a pending exception", async () => {
        const order = await paidOrder()
        const so = (
          await api.post(
            `/admin/ac/supplier-orders`,
            { store_id: STORE_A, order_id: order.id },
            { ...ok, ...admin }
          )
        ).data.supplier_orders[0]
        await soService().claimSubmission({
          supplier_order_id: so.id,
          store_id: STORE_A,
          worker_id: "dead_worker",
          actor: { type: "system", id: "t" },
          lease_ms: 1000,
        } as any)
        await new Promise((r) => setTimeout(r, 1200))
        // No exception port for the first run: the uncertain exception is kept as pending.
        container.register(EXCEPTION_PORT_KEY, asValue(null))
        const first = await supplierOrderSweepJob(container, 50)
        expect(first).toMatchObject({ swept: 1 })
        expect(
          (await soService().getSupplierOrder(so.id, STORE_A)).status
        ).toBe("submission_uncertain")
        expect(connector.sendCount(so.idempotency_key)).toBe(0)
        expect(emitted).toContain("ac.supplier_order.uncertain")
        // Next run with the port bound: any pending exception is opened and cleared.
        container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
        await soService().recordPendingException({
          supplier_order_id: so.id,
          store_id: STORE_A,
          exception: {
            kind: "supplier_submission_uncertain",
            reason_code: "claim_expired",
            supplier_order_id: so.id,
            order_id: order.id,
            store_id: STORE_A,
          },
          reason: "no_exception_port",
        })
        const second = await supplierOrderSweepJob(container, 50)
        expect(second).toMatchObject({
          exceptions_opened: 1,
          exceptions_failed: 0,
        })
        expect(exceptions.opened.map((e) => e.dedupe_key)).toContain(
          `supplier_submission_uncertain:${so.id}:claim_expired`
        )
        expect(
          (await soService().listPendingExceptions({ limit: 500 })).map(
            (p) => p.supplier_order_id
          )
        ).not.toContain(so.id)
      })
    })
  },
})
