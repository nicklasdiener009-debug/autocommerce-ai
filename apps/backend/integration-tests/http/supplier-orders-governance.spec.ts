import { existsSync } from "node:fs"
import { join } from "node:path"
import { asValue } from "@medusajs/framework/awilix"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../src/lib/ops/governance-port"
import type { RoutingOffer } from "../../src/lib/order-ops/routing"
import {
  SUPPLIER_ORDER_CONNECTORS_KEY,
  singleConnectorRegistry,
} from "../../src/lib/supplier-orders/registry"
import { SimulationSupplierOrderConnector } from "../../src/lib/supplier-orders/simulation"
import { ORDER_PAYMENT_FACTS_KEY } from "../../src/workflows/post-purchase/sources"
import {
  ORDER_FACTS_KEY,
  ROUTING_OFFERS_KEY,
  type OrderFacts,
} from "../../src/workflows/supplier-orders/sources"

/**
 * Supplier order submit against the REAL governance module (AG-011-01), no
 * fake governance port: the simulated submit must pass the catalogue's
 * max_data_age_s with the offer observation time, use a lowercase market,
 * and end in allow within the simulation budget (seeded by the governance
 * migration: supplier_purchase, simulation, EUR 10 000 total). Order facts, routing offers
 * and the connector are synthetic (simulation, no network, no payment).
 *
 * The governance module is a separate package of the same wave; this spec
 * runs once both are in one tree (the wave integration branch). On a tree
 * without it the suite is skipped and says so.
 */

const HAS_GOVERNANCE = existsSync(
  join(__dirname, "../../src/modules/governance/index.ts")
)
if (!HAS_GOVERNANCE) {
  console.warn(
    "supplier-orders-governance.spec: src/modules/governance is not in this tree; suite skipped"
  )
}

applyTestEnv()
process.env.SUPPLIER_ORDERS_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/supplier-orders"
const STORE = "sc_store_gov"
const SUPPLIER = "sup_sim_gov"

const facts = (order_id: string): OrderFacts => ({
  order_id,
  store_id: STORE,
  currency: "eur",
  destination_country: "NL",
  lines: [
    { order_line_id: `${order_id}_l1`, variant_id: "var_g1", quantity: 2 },
  ],
  payment: { verified: true, reason: "captured" },
})

const offer = (stock_observed_at: string): RoutingOffer => ({
  variant_id: "var_g1",
  supplier_id: SUPPLIER,
  supplier_variant_ref: "SIM-var_g1",
  supplier_active: true,
  link_quarantined: false,
  sellable: "in_stock",
  stock_observed_at,
  cost_minor: 700,
  cost_currency: "eur",
  approved_cost_minor: 700,
  cost_alert_threshold_bp: 1000,
  ships_to: ["NL"],
  reliability_bp: null,
  preferred: false,
})

const suite = HAS_GOVERNANCE ? describe : describe.skip

suite("supplier order submit with the real governance module", () => {
  medusaIntegrationTestRunner({
    testSuite: ({ api, getContainer }) => {
      let container: MedusaContainer
      let admin: { headers: Record<string, string> }
      let adminId: string
      const ok = { validateStatus: () => true }
      const exceptions = new RecordingExceptionPort()
      const orders = new Map<string, OrderFacts>()
      let offers: RoutingOffer[] = []
      const connector = new SimulationSupplierOrderConnector()
      const post = (p: string, b: unknown) =>
        api.post(`${BASE}${p}`, b, { ...ok, ...admin })

      async function created(order_id: string) {
        orders.set(order_id, facts(order_id))
        const r = await post("", { store_id: STORE, order_id })
        expect(r.status).toBe(201)
        return r.data.supplier_orders[0]
      }

      const governance = () => container.resolve(GOVERNANCE_PORT_KEY) as any

      beforeAll(async () => {
        container = getContainer()
        const user = await container
          .resolve(Modules.USER)
          .createUsers({ email: "supplier-orders-gov@example.test" })
        adminId = user.id
        admin = {
          headers: {
            authorization: `Bearer ${generateJwtToken(
              {
                actor_id: user.id,
                actor_type: "user",
                auth_identity_id: "authid_test",
                app_metadata: { user_id: user.id },
              },
              { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
            )}`,
          },
        }
      })

      beforeEach(() => {
        // Only the supporting ports are bound; governance is the module.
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
        exceptions.opened.length = 0
        offers = [offer(new Date().toISOString())]
      })

      it("resolves the real governance module, not a fake", () => {
        const g = governance()
        expect(typeof g.authorize).toBe("function")
        expect(typeof g.setBudgetLimit).toBe("function")
      })

      it("fresh offer data: allow within the seeded simulation budget, one send, confirmed", async () => {
        const so = await created("order_gov_1")
        const r = await post(`/${so.id}/submit`, { store_id: STORE })
        expect([r.status, r.data.code, r.data.reasons]).toEqual([
          200,
          undefined,
          undefined,
        ])
        expect(r.data).toMatchObject({
          outcome: "accepted",
          supplier_order: { status: "accepted" },
        })
        expect(connector.sendCount(so.idempotency_key)).toBe(1)
        const trace = await api.get(
          `${BASE}/orders/order_gov_1/trace?store_id=${STORE}`,
          { ...ok, ...admin }
        )
        expect(JSON.stringify(trace.data)).toContain('"decision":"allow"')
      })

      it("over the simulation budget: budget_exceeded, never stale_data, nothing sent", async () => {
        await governance().setBudgetLimit(
          {
            category: "supplier_purchase",
            mode: "simulation",
            store_id: STORE,
            period: "total",
            period_start: "2026-01-01T00:00:00.000Z",
            currency: "eur",
            limit_minor: 100,
          },
          { type: "admin", id: adminId }
        )
        const so = await created("order_gov_2")
        const r = await post(`/${so.id}/submit`, { store_id: STORE })
        expect([r.status, r.data.code]).toEqual([403, "governance_denied"])
        expect(r.data.reasons).toEqual(["budget_exceeded"])
        expect(connector.sendCount(so.idempotency_key)).toBe(0)
      })

      it("offer data older than 15 minutes is denied as stale_data before any send", async () => {
        offers = [offer(new Date(Date.now() - 20 * 60_000).toISOString())]
        const so = await created("order_gov_stale")
        const r = await post(`/${so.id}/submit`, { store_id: STORE })
        expect(r.status).toBe(403)
        expect(r.data.reasons).toEqual(["stale_data"])
        expect(connector.sendCount(so.idempotency_key)).toBe(0)
      })
    },
  })
})
