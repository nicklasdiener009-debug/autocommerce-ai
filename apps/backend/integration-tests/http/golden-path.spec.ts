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
 * B138-05: golden-path journey for both stores (NL and DE) with the Stripe
 * FIXTURE, real routes and real modules, in one process (about 1 minute).
 *
 * browse -> cart -> checkout -> signed webhook -> paid order -> supplier order
 * (create, submit, ship, deliver) -> return (request, authorise, receive) ->
 * refund through the real Stripe executor -> return closed. Asserts the order
 * state, the finance ledger (capture, supplier cost, refund, each once), the
 * invoice and credit note (once each), mails queued (order confirmation and refund, nl and de) and store isolation.
 *
 * Not covered here, on purpose: the real Stripe hosted page (e2e.yml).
 * Governance is a scripted allow port; the supplier is the simulation
 * connector; Stripe is the local fixture. No live service.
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

type Journey = {
  name: "nl" | "de"
  address: Record<string, string>
  email: string
  confirmation: RegExp
  refund: RegExp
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

    async function run(j: Journey) {
      const store =
        j.name === "nl"
          ? {
              channel: seed.sales_channel_id,
              key: seed.publishable_key,
              region: seed.region_ids.nl,
              handles: seed.product_handles,
            }
          : {
              channel: seed.store2!.sales_channel_id,
              key: seed.store2!.publishable_key,
              region: seed.region_ids.de,
              handles: seed.store2!.product_handles,
            }
      const shop = { headers: { "x-publishable-api-key": store.key } }
      const sget = (p: string) => api.get(p, { ...ok, ...shop })
      const spost = (p: string, b: unknown = {}) =>
        api.post(p, b, { ...ok, ...shop })

      // 1. Browse: the store lists only its own products.
      const listed = await sget("/store/products?limit=50&fields=handle")
      expect(listed.status).toBe(200)
      const handles = (listed.data.products as { handle: string }[]).map(
        (p) => p.handle
      )
      expect(handles.length).toBeGreaterThan(0)
      for (const h of handles) expect(store.handles).toContain(h)
      // Store 1 sells demo-cap (not in store 2's catalogue); store 2 sells demo-mug at +10 %.
      const buy = j.name === "nl" ? "demo-cap" : "demo-mug"
      expect(handles).toContain(buy)
      if (j.name === "de") expect(handles).not.toContain("demo-cap")

      // 2. Cart with shipping.
      const cart = await spost("/store/carts", { region_id: store.region })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      expect(
        (
          await spost(`/store/carts/${cartId}/line-items`, {
            variant_id: await variantOf(buy),
            quantity: 2,
          })
        ).status
      ).toBe(200)
      expect(
        (
          await spost(`/store/carts/${cartId}`, {
            email: j.email,
            shipping_address: j.address,
            billing_address: j.address,
          })
        ).status
      ).toBe(200)
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      expect(opts.data.shipping_options.length).toBeGreaterThan(0)
      expect(
        (
          await spost(`/store/carts/${cartId}/shipping-methods`, {
            option_id: opts.data.shipping_options[0].id,
          })
        ).status
      ).toBe(200)

      // 3. Checkout -> Stripe fixture session -> paid -> signed webhook.
      const started = await spost(`/store/ac/checkout/${cartId}/start`)
      status(started, 200)
      const csId = [...stripe.sessions.keys()][0]
      const session = stripe.markPaid(csId)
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
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const order = await waitFor(async () => {
        const { data } = await query.graph({
          entity: "order",
          fields: [
            "id",
            "email",
            "sales_channel_id",
            "currency_code",
            "items.id",
            "items.variant_id",
            "items.quantity",
            "payment_collections.payments.captured_at",
          ],
          filters: { id: orderId },
        })
        const o = data[0] as any
        return o?.payment_collections?.[0]?.payments?.[0]?.captured_at
          ? o
          : null
      })
      expect(order.sales_channel_id).toBe(store.channel)
      expect(order.currency_code).toBe("eur")
      expect(order.items).toHaveLength(1)
      const captured = session.amount_total as number

      // Order confirmation mail queued for the buyer (locale from the address).
      await waitFor(async () =>
        mails(ORDER_CONFIRMATION, j.email).length ? true : null
      )
      expect(mails(ORDER_CONFIRMATION, j.email)).toHaveLength(1)

      // Invoice: issued once for the paid order, for the captured gross amount.
      const invoicesOf = async () =>
        (
          await aget(
            "/admin/ac/invoices",
            `?store_id=${store.channel}&order_id=${orderId}`
          )
        ).data.invoices as {
          kind: string
          number: string
          currency: string
          gross_minor: number
          original_invoice_id: string | null
        }[]
      const invoice = await waitFor(async () => {
        const l = await invoicesOf()
        return l.length ? l : null
      })
      expect(invoice).toHaveLength(1)
      expect(invoice[0]).toMatchObject({
        currency: "EUR",
        gross_minor: captured,
        original_invoice_id: null,
      })
      expect(invoice[0].number).toBeTruthy()

      // 4. Supplier order: order-ops places it by itself after payment (route,
      // create, submit); a manual create here would race it. Wait for it, then
      // the supplier ships and the parcel is delivered.
      const so = await waitFor(
        async () => {
          const l = await aget(
            SO,
            `?store_id=${store.channel}&order_id=${orderId}`
          )
          const row = l.data.supplier_orders?.[0]
          return row &&
            ["accepted", "shipped", "delivered"].includes(row.status)
            ? row
            : null
        },
        { timeoutMs: 30000 }
      )
      expect(
        await aget(SO, `?store_id=${store.channel}&order_id=${orderId}`)
      ).toMatchObject({ data: { count: 1 } })
      const sync = await apost(SO, `/${so.id}/sync`, {
        store_id: store.channel,
      })
      status(sync, 200)
      expect(["shipped", "delivered"]).toContain(
        sync.data.supplier_order.status
      )
      const trace = await aget(
        SO,
        `/orders/${orderId}/trace?store_id=${store.channel}`
      )
      const shipment = trace.data.trace.supplier_orders[0].shipments[0]
      expect(shipment.status).toBe("in_transit")
      status(
        await apost(SO, `/${so.id}/shipments/${shipment.id}/status`, {
          store_id: store.channel,
          status: "out_for_delivery",
        }),
        200
      )
      const done = await apost(
        SO,
        `/${so.id}/shipments/${shipment.id}/status`,
        { store_id: store.channel, status: "delivered" }
      )
      status(done, 200)
      expect(done.data.shipment.status).toBe("delivered")
      expect(
        (await aget(SO, `/${so.id}?store_id=${store.channel}`)).data
          .supplier_order.status
      ).toBe("delivered")

      // 5. Return: request, authorise, in transit, received.
      const lineId = order.items[0].id as string
      const ret = await apost(PP, "/returns", {
        store_id: store.channel,
        order_id: orderId,
        lines: [{ order_line_id: lineId, quantity: 1 }],
        reason_code: "damaged",
        idempotency_key: `gp-${j.name}-ret-${++keyN}`,
      })
      status(ret, 201)
      const rid = ret.data.return_request.id as string
      const decide = await apost(PP, `/returns/${rid}/decide`, {
        store_id: store.channel,
        decision: "authorise",
        reason_code: "checked",
      })
      expect(decide.data.return_request.status).toBe("authorised")
      const tr = (to: string, extra: Record<string, unknown> = {}) =>
        apost(PP, `/returns/${rid}/transition`, {
          store_id: store.channel,
          to,
          reason_code: "update",
          ...extra,
        })
      expect(
        (await tr("in_transit", { supplier_return_ref: "RMA-GP" })).data
          .return_request.status
      ).toBe("in_transit")
      expect(
        (await tr("received", { evidence_ref: "scan:gp" })).data.return_request
          .status
      ).toBe("received")

      // 6. Refund of the returned unit through the real Stripe executor.
      const refundAmount = Math.floor(captured / 2)
      const refund = await apost(PP, "/refunds", {
        store_id: store.channel,
        order_id: orderId,
        amount_minor: refundAmount,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id: rid,
        idempotency_key: `gp-${j.name}-ref-${++keyN}`,
      })
      status(refund, 201)
      const refundId = refund.data.refund.id as string
      const ex = await apost(PP, `/refunds/${refundId}/execute`, {
        store_id: store.channel,
      })
      expect(ex.data).toMatchObject({ outcome: "succeeded" })
      expect(stripe.refunds.size).toBe(1)
      expect([...stripe.refunds.values()][0]).toMatchObject({
        amount: refundAmount,
        currency: "eur",
        payment_intent: session.payment_intent,
      })
      const closed = await tr("closed")
      expect(closed.data.return_request).toMatchObject({
        status: "closed",
        refund_request_id: refundId,
      })

      // 7. Ledger: capture, supplier cost and refund, each exactly once.
      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
      const { entries } = await waitFor(async () => {
        const r = await ledger.listEntries({
          store_id: store.channel,
          order_id: orderId,
        })
        return r.entries.some((e: any) => e.kind === "supplier_cost") ? r : null
      })
      const kinds = entries.map((e: any) => e.kind)
      expect(kinds.filter((k: string) => k === "customer_capture_ref")).toEqual(
        ["customer_capture_ref"]
      )
      expect(kinds.filter((k: string) => k === "supplier_cost")).toEqual([
        "supplier_cost",
      ])
      const refunds = entries.filter(
        (e: any) => e.kind === "customer_refund_ref"
      )
      expect(refunds).toHaveLength(1)
      expect(refunds[0].amount_minor).toBe(-refundAmount)

      // Credit note for the refund, linked to the invoice, issued once.
      const notes = await waitFor(async () => {
        const l = await invoicesOf()
        return l.length > 1 ? l : null
      })
      expect(notes).toHaveLength(2)
      const credit = notes.find((n) => n.original_invoice_id !== null)!
      expect(Math.abs(credit.gross_minor)).toBe(refundAmount)
      expect(credit.number).not.toBe(invoice[0].number)
      expect(await invoicesOf()).toHaveLength(2)

      // 8. Mail language follows the shipping country.
      expect(mails(ORDER_CONFIRMATION, j.email)[0].subject).toMatch(
        j.confirmation
      )
      // Mails queued to this buyer only: return approved, received, refund.
      await waitFor(async () =>
        mails(REFUND_ISSUED, j.email).length ? true : null
      )
      await settle(1000)
      expect(mails(REFUND_ISSUED, j.email)).toHaveLength(1)
      expect(mails(REFUND_ISSUED, j.email)[0].subject).toMatch(j.refund)
      expect(mails(RETURN_APPROVED, j.email)).toHaveLength(1)
      expect(mails(RETURN_RECEIVED, j.email)).toHaveLength(1)

      // 9. Store isolation: the other store cannot read this order's supplier order.
      const other =
        store.channel === seed.sales_channel_id
          ? seed.store2!.sales_channel_id
          : seed.sales_channel_id
      expect((await aget(SO, `/${so.id}?store_id=${other}`)).status).toBe(404)
    }

    it("store NL: browse to refund, ledger and mails in Dutch", async () => {
      await run({
        name: "nl",
        address: ADDRESSES.nl,
        email: "gp-nl@example.test",
        confirmation: /Bevestiging van je bestelling/,
        refund: /Terugbetaling/,
      })
    })

    it("store DE: browse to refund, ledger and mails in German", async () => {
      await run({
        name: "de",
        address: ADDRESSES.de,
        email: "gp-de@example.test",
        confirmation: /Bestätigung deiner Bestellung/,
        refund: /Erstattung/,
      })
    })
  },
})
