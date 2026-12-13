import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  bindMarginFloorFixture,
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_EMAIL,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { COMMERCE_ANALYTICS_MODULE } from "../../src/modules/commerce-analytics"
import {
  containerEntryStore,
  containerOrderSource,
} from "../../src/lib/analytics/stripe/medusa"
import { syncStripeMeasurement } from "../../src/lib/analytics/stripe/sync"
import { amsterdamDay } from "../../src/lib/analytics/stripe/days"
import type {
  PaymentIntentView,
  RefundView,
  StripeReadPort,
} from "../../src/lib/analytics/stripe/ports"

/**
 * AG-008-04: the refund-to-order mapping against a real database. The order
 * is made by the real checkout path (start route, FIXTURE Stripe Checkout,
 * locally signed webhook), so the payment session, payment collection,
 * order link and captured payment have exactly the shape our provider
 * writes. Stripe reads in the sync use an in-memory reader; nothing calls
 * the real Stripe API.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

const stripe = new StripeFixtureServer()

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

/** An in-memory, read-only Stripe reader. */
function fakeReader(data: {
  intents: Record<string, PaymentIntentView>
  refunds: Record<string, RefundView[]>
  account: RefundView[]
}): StripeReadPort {
  return {
    async retrievePaymentIntent(id) {
      const pi = data.intents[id]
      if (!pi) throw new Error("no such payment intent")
      return pi
    },
    listRefunds: async (pi) => data.refunds[pi] ?? [],
    listRefundsSince: async () => data.account,
    async retrieveCheckoutSession() {
      throw new Error("not expected")
    },
  }
}

const intent = (session_id: string, fee: number): PaymentIntentView => ({
  livemode: false,
  currency: "eur",
  status: "succeeded",
  metadata: { session_id },
  latest_charge: {
    livemode: false,
    currency: "eur",
    balance_transaction: { fee, currency: "eur" },
  },
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    const ok = { validateStatus: () => true }
    const headers = () => ({ "x-publishable-api-key": seed.publishable_key })
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: headers() })
    const get = (path: string) => api.get(path, { ...ok, headers: headers() })
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const analytics = () => container.resolve(COMMERCE_ANALYTICS_MODULE) as any
    const lines: string[] = []
    const logger = {
      info: (m: string) => lines.push(m),
      warn: (m: string) => lines.push(m),
    }

    /** A paid order through the real checkout and webhook path. */
    async function paidOrder() {
      const created = await post("/store/carts", {
        region_id: seed.region_ids.nl,
        locale: "nl-NL",
      })
      expect(created.status).toBe(200)
      const cartId = created.data.cart.id as string
      const { data: variants } = await query().graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: "DEMO-MUG-STD" },
      })
      expect(
        (
          await post(`/store/carts/${cartId}/line-items`, {
            variant_id: variants[0].id,
            quantity: 2,
          })
        ).status
      ).toBe(200)
      expect(
        (
          await post(`/store/carts/${cartId}`, {
            email: TEST_EMAIL,
            shipping_address: NL_ADDRESS,
            billing_address: NL_ADDRESS,
          })
        ).status
      ).toBe(200)
      const opts = await get(`/store/shipping-options?cart_id=${cartId}`)
      expect(
        (
          await post(`/store/carts/${cartId}/shipping-methods`, {
            option_id: opts.data.shipping_options[0].id,
          })
        ).status
      ).toBe(200)
      expect((await post(`/store/ac/checkout/${cartId}/start`)).status).toBe(
        200
      )
      const { data: carts } = await query().graph({
        entity: "cart",
        fields: [
          "payment_collection.payment_sessions.id",
          "payment_collection.payment_sessions.data",
        ],
        filters: { id: cartId },
      })
      const ps = carts[0].payment_collection.payment_sessions[0]
      const ev = signedEvent(
        "checkout.session.completed",
        stripe.markPaid(ps.data.checkout_session_id)
      )
      const res = await api.post(WEBHOOK_PATH, ev.payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": ev.header,
        },
        transformRequest: [(d: unknown) => d],
      })
      expect(res.status).toBe(200)
      const rows = await waitFor(async () => {
        const r = await ordersForCart(container, cartId)
        return r.length ? r : null
      })
      const order_id = rows[0].order_id as string
      // Wait until the payment is captured, as the sync requires.
      const order = await waitFor(async () => {
        const o = await containerOrderSource(container).orderForPaymentSession(
          ps.id
        )
        const captured = o?.payment_collections?.some((pc: any) =>
          pc?.payments?.some((p: any) => p?.captured_at)
        )
        return captured ? o : null
      })
      return { order_id, session_id: ps.id as string, order }
    }

    beforeAll(async () => {
      container = getContainer()
      // B140-08: carts outside the stores keep the margin floor too.
      bindMarginFloorFixture(container)
      seed = await seedDemo(container)
    })

    it("maps a payment session of our provider to its captured order", async () => {
      const { order_id, session_id, order } = await paidOrder()
      expect(order!.id).toBe(order_id)
      expect(order!.currency_code).toBe("eur")
      expect(order!.sales_channel_id).toEqual(expect.any(String))
      const payment = order!.payment_collections![0].payments![0]
      expect(payment.provider_id).toBe("pp_stripe-checkout_stripe-checkout")
      expect(payment.data).toEqual(expect.objectContaining({ session_id }))
      // One line with a readable total, as the fee split needs.
      expect(order!.items).toHaveLength(1)
      expect(Number(order!.items![0].total)).toBeGreaterThan(0)
      expect(
        await containerOrderSource(container).orderForPaymentSession(
          "payses_01ZZZZZZZZZZZZZZZZZZZZZZZZ"
        )
      ).toBeNull()

      // A new order: the fee is read and written for its one line.
      const pi = String(payment.data!.payment_intent_id)
      const r = await syncStripeMeasurement(
        {
          stripe: fakeReader({
            intents: { [pi]: intent(session_id, 62) },
            refunds: {},
            account: [],
          }),
          orders: containerOrderSource(container),
          entries: containerEntryStore(container),
          logger,
        },
        new Date()
      )
      expect(r).toMatchObject({ counts: { orders: 1, skipped: 0 } })
      expect(
        await analytics().entriesAsOf({
          kind: "payment_fee_minor",
          order_line_id: order!.items![0].id,
          at: new Date(Date.now() + 60_000),
        })
      ).toEqual([expect.objectContaining({ order_id, value: "62" })])
    })

    it("writes a later refund on an older order through the account-wide scan, and holds the date for an unmapped one", async () => {
      const { order_id, session_id, order } = await paidOrder()
      const store = order!.sales_channel_id as string
      const item = order!.items![0]
      const pi = String(
        order!.payment_collections![0].payments![0].data!.payment_intent_id ??
          "pi_fixture1"
      )
      const today = amsterdamDay(new Date())
      // Refunds were checked up to today: the order is an older order.
      await analytics().addEntry({
        kind: "refunds_checked_until",
        store_id: store,
        value: today,
        source_note_code: "stripe_dashboard",
        entered_by: "integration_test",
      })
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
      const run = (reader: StripeReadPort) =>
        syncStripeMeasurement(
          {
            stripe: reader,
            orders: containerOrderSource(container),
            entries: containerEntryStore(container),
            logger,
          },
          tomorrow
        )

      const refund = { amount: 121, currency: "eur", status: "succeeded" }
      await run(
        fakeReader({
          intents: { [pi]: intent(session_id, 62) },
          refunds: { [pi]: [refund] },
          account: [{ ...refund, payment_intent: pi }],
        })
      )
      const written = await analytics().entriesAsOf({
        kind: "refund_minor",
        order_line_id: item.id,
        at: new Date(Date.now() + 60_000),
      })
      expect(written).toEqual([
        expect.objectContaining({
          order_id,
          store_id: store,
          value: "100",
          source_note_code: "stripe_dashboard",
          entered_by: "system_stripe_sync",
        }),
      ])
      // The fee was not read again for an older order.
      expect(
        await analytics().entriesAsOf({
          kind: "payment_fee_minor",
          order_line_id: item.id,
          at: new Date(Date.now() + 60_000),
        })
      ).toEqual([])
      expect(await analytics().refundsCheckedUntil(store)).toBe(today)

      // A refund of ours whose session has no order: blocked, date held.
      lines.length = 0
      await run(
        fakeReader({
          intents: {
            pi_lost: intent("payses_01ZZZZZZZZZZZZZZZZZZZZZZZZ", 1),
          },
          refunds: {},
          account: [{ ...refund, payment_intent: "pi_lost" }],
        })
      )
      expect(lines).toContain(
        "[measurement-stripe] measurement.stripe_blocked refund_unmapped=1"
      )
      expect(await analytics().refundsCheckedUntil(store)).toBe(today)
    })
  },
})
