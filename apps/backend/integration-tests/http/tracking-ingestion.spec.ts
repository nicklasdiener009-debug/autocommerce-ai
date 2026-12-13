import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  applyTestEnv,
  FIXTURE_PORT,
  ordersForCart,
  signedEvent,
  TEST_ENV,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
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
import { ROUTING_OFFERS_KEY } from "../../src/workflows/supplier-orders/sources"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"
import {
  REFUND_ISSUED,
  RETURN_APPROVED,
  RETURN_RECEIVED,
} from "../../src/modules/notifications/templates/customer"
import { ORDER_CONFIRMATION } from "../../src/modules/notifications/templates"

/**
 * B148-03: how supplier tracking reaches the customer. Real checkout against
 * the Stripe fixture, the real order-ops flow and supplier-order module, the
 * simulation connector (partial_shipment: one parcel with a simulated tracking
 * number), then an admin-recorded second parcel (carrier postnl). Asserts the
 * order status page (store route, guest token) and the fulfilment mails.
 * Findings are in reports-0915/B148-03-tracking-ingestion.md.
 */

applyTestEnv()
process.env.LEGAL_SELLER_NAME = "Example Handel B.V."
process.env.LEGAL_SELLER_STREET = "Teststraat 1"
process.env.LEGAL_SELLER_POSTAL_CODE = "1011 AA"
process.env.LEGAL_SELLER_CITY = "Amsterdam"
process.env.LEGAL_SELLER_COUNTRY = "NL"
process.env.LEGAL_SELLER_VAT_ID = "NL000000000B01"
process.env.MAIL_TRANSPORT = "memory"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "10000"
process.env.SUPPLIER_ORDERS_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const PP = "/admin/ac/post-purchase"
const SO = "/admin/ac/supplier-orders"
const stripe = new StripeFixtureServer()

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

class AllowGovernance implements GovernancePort {
  calls: AuthorizeRequest[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    return {
      decision: "allow",
      policy_version: "fake-v1",
      reservation_id: "r1",
    }
  }
  async confirm() {}
  async isPaused() {
    return false
  }
}

const ADDRESSES: Record<"nl" | "de", Record<string, string>> = {
  nl: {
    first_name: "Testa",
    last_name: "Klant",
    address_1: "Teststraat 1",
    postal_code: "1011 AB",
    city: "Amsterdam",
    country_code: "nl",
  },
  de: {
    first_name: "Testa",
    last_name: "Kunde",
    address_1: "Teststrasse 1",
    postal_code: "10115",
    city: "Berlin",
    country_code: "de",
  },
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let keyN = 0
    const ok = { validateStatus: () => true }
    const connector = new SimulationSupplierOrderConnector()
    const governance = new AllowGovernance()
    const exceptions = new RecordingExceptionPort()

    const apost = (base: string, p: string, b: unknown) =>
      api.post(`${base}${p}`, b, { ...ok, ...admin })
    const aget = (base: string, p: string) =>
      api.get(`${base}${p}`, { ...ok, ...admin })
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const mails = (template: string, to: string) =>
      memoryOutbox.filter((m) => m.template === template && m.to === to)
    const status = (r: { status: number; data: unknown }, want: number) => {
      if (r.status !== want)
        throw new Error(
          `HTTP ${r.status} != ${want}: ${JSON.stringify(r.data)}`
        )
    }
    const settle = async (ms = 2000) => new Promise((r) => setTimeout(r, ms))

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, { secondStore: true })
      expect(seed.store2).toBeTruthy()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "golden-path@example.test" })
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
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
      container.register(
        SUPPLIER_ORDER_CONNECTORS_KEY,
        asValue(singleConnectorRegistry(connector))
      )
      // Routing offers: one synthetic supplier for whatever variants are asked.
      container.register(
        ROUTING_OFFERS_KEY,
        asValue({
          offersFor: async (ids: string[]): Promise<RoutingOffer[]> =>
            ids.map((variant_id) => ({
              variant_id,
              supplier_id: "sup_golden",
              supplier_variant_ref: `GOLD-${variant_id}`,
              supplier_active: true,
              link_quarantined: false,
              sellable: "in_stock",
              stock_observed_at: new Date().toISOString(),
              cost_minor: 300,
              cost_currency: "eur",
              approved_cost_minor: 300,
              cost_alert_threshold_bp: 1000,
              ships_to: ["NL", "DE"],
              reliability_bp: null,
              preferred: false,
            })),
        })
      )
    })

    beforeEach(() => {
      stripe.reset()
      resetOutbox()
    })

    async function variantOf(handle: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["variants.id"],
        filters: { handle },
      })
      return (data[0] as any).variants[0].id as string
    }

    it("supplier poll + admin parcel reach the status page and the shipped mails", async () => {
      connector.setDefaultScenario("partial_shipment")
      const shop = {
        headers: { "x-publishable-api-key": seed.publishable_key },
      }
      const sget = (p: string, h: object = shop) => api.get(p, { ...ok, ...h })
      const spost = (p: string, b: unknown = {}) =>
        api.post(p, b, { ...ok, ...shop })
      const email = "track-nl@example.test"
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      const cartId = cart.data.cart.id as string
      await spost(`/store/carts/${cartId}/line-items`, {
        variant_id: await variantOf("demo-cap"),
        quantity: 2,
      })
      await spost(`/store/carts/${cartId}`, {
        email,
        shipping_address: ADDRESSES.nl,
        billing_address: ADDRESSES.nl,
      })
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      await spost(`/store/carts/${cartId}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      const started = await spost(`/store/ac/checkout/${cartId}/start`)
      expect(started.status).toBe(200)
      const session = stripe.markPaid([...stripe.sessions.keys()][0])
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      expect((await deliver(payload, header)).status).toBe(200)
      const [link] = await waitFor(async () => {
        const l = await ordersForCart(container, cartId)
        return l.length ? l : null
      })
      const orderId = link.order_id as string
      const ref = started.data.order_ref as string
      const token = started.data.access_token as string
      const statusOf = async () =>
        (
          await api.get(`/store/ac/orders/${encodeURIComponent(ref)}/status`, {
            ...ok,
            headers: {
              "x-publishable-api-key": seed.publishable_key,
              "x-ac-order-token": token,
            },
          })
        ).data
      const parcels = async () => (await statusOf()).shipments ?? []

      // Path 1: supplier side (order-ops submits, polls the connector, records parcels).
      const so = await waitFor(
        async () => {
          const l = await api.get(
            `${SO}?store_id=${seed.sales_channel_id}&order_id=${orderId}`,
            { ...ok, ...admin }
          )
          return l.data.supplier_orders?.[0]
        },
        { timeoutMs: 30000 }
      )
      await api.post(
        `${SO}/${so.id}/sync`,
        { store_id: seed.sales_channel_id },
        { ...ok, ...admin }
      )
      const first = await waitFor(async () => {
        const p = await parcels()
        return p.length ? p : null
      })
      expect(first).toHaveLength(1)
      expect(first[0].tracking_number).toMatch(/^SIM[0-9A-F]{12}$/)
      expect(first[0].tracking_url).toBeNull()

      // Path 2: an admin records the second parcel (rest of the goods).
      const detail = await api.get(
        `${SO}/${so.id}?store_id=${seed.sales_channel_id}`,
        { ...ok, ...admin }
      )
      const items = detail.data.supplier_order.items
      const manual = await api.post(
        `${SO}/${so.id}/shipments`,
        {
          store_id: seed.sales_channel_id,
          idempotency_key: "b148-03-" + "parcel",
          carrier_code: "postnl",
          tracking_number: "3SBXX1234567",
          tracking_url: "https://jouw.postnl.nl/track-and-trace/3SBXX1234567",
          items: [{ supplier_order_item_id: items[0].id, quantity: 1 }],
        },
        { ...ok, ...admin }
      )
      expect([200, 201]).toContain(manual.status)
      const both = await waitFor(async () => {
        const p = await parcels()
        return p.length > 1 ? p : null
      })
      expect(both.map((p: any) => p.tracking_number).sort()).toEqual(
        ["3SBXX1234567", first[0].tracking_number].sort()
      )
      const postnl = both.find((p: any) => p.tracking_number === "3SBXX1234567")
      expect(postnl.tracking_url).toBe(
        "https://jouw.postnl.nl/track-and-trace/3SBXX1234567"
      )

      // Mails: tracking numbers reach the buyer.
      await settle(1500)
      const mailsTo = memoryOutbox.filter((m) => m.to === email)
      const sent = (template: string) =>
        mailsTo.filter((m) => m.template === template)
      // First parcel: partial-shipment mail with its tracking number.
      expect(sent("fulfilment-partially-shipped")).toHaveLength(1)
      expect(sent("fulfilment-partially-shipped")[0].text).toContain(
        first[0].tracking_number
      )
      // All goods shipped after the admin parcel: one shipped mail with both numbers.
      expect(sent("fulfilment-shipped")).toHaveLength(1)
      for (const n of [first[0].tracking_number, "3SBXX1234567"])
        expect(sent("fulfilment-shipped")[0].text).toContain(n)
      expect(sent("fulfilment-shipped")[0].text).toContain(
        "jouw.postnl.nl/track-and-trace/3SBXX1234567"
      )
    })
  },
})
