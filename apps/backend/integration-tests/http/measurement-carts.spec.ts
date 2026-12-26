import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/medusa/core-flows"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_EMAIL,
  TEST_ENV,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { dayOf } from "../../src/lib/analytics/read"
import { storeSetup } from "../../src/modules/store-launch/setup"

/**
 * Cart counts in the measurement report (AG-008-05b, D-033 (2)). Real
 * Postgres and Redis. One store with one paid order; a second cart gets the
 * product added, raised and removed. With the switch off nothing is read;
 * with it on that cart counts once.
 */

applyTestEnv()
// The report poll below can exceed the default 60 requests a minute in CI.
process.env.MEASUREMENT_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const SKU = "DEMO-MUG-STD"
const DE_ADDRESS = NL_ADDRESS
const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let user_id = ""
    let variant_id = ""
    let store = { id: "", sales_channel_id: "" }
    let key = ""
    const ok = { validateStatus: () => true }
    const secret: string[] = []
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const storeApi = { ...ok, headers: {} as Record<string, string> }
    const today = () => dayOf(new Date())
    const measure = async () => {
      const d = today()
      const r = await api.get(
        `/admin/ac/measurement/products?store_id=${store.sales_channel_id}&market=nl&from=${d}&to=${d}`,
        { ...ok, ...admin }
      )
      expect(r.status).toBe(200)
      return r.data.measurement
    }
    const store_ = () => ({ ...ok, headers: { "x-publishable-api-key": key } })

    async function placeOrder(
      market: "nl" | "de",
      sales_channel_id: string,
      deliveries: number
    ) {
      const created = await api.post(
        "/store/carts",
        {
          region_id: seed.region_ids[market],
          sales_channel_id,
          locale: market === "de" ? "de-DE" : "nl-NL",
        },
        store_()
      )
      expect(created.status).toBe(200)
      const cartId = created.data.cart.id as string
      expect(
        (
          await api.post(
            `/store/carts/${cartId}/line-items`,
            { variant_id, quantity: 2 },
            store_()
          )
        ).status
      ).toBe(200)
      const address = market === "de" ? DE_ADDRESS : NL_ADDRESS
      expect(
        (
          await api.post(
            `/store/carts/${cartId}`,
            {
              email: TEST_EMAIL,
              shipping_address: address,
              billing_address: address,
            },
            store_()
          )
        ).status
      ).toBe(200)
      const opts = await api.get(
        `/store/shipping-options?cart_id=${cartId}`,
        store_()
      )
      expect(
        (
          await api.post(
            `/store/carts/${cartId}/shipping-methods`,
            { option_id: opts.data.shipping_options[0].id },
            store_()
          )
        ).status
      ).toBe(200)
      const start = await api.post(
        `/store/ac/checkout/${cartId}/start`,
        {},
        store_()
      )
      expect(start.status).toBe(200)
      secret.push(cartId, start.data.order_ref)
      if (deliveries === 0)
        return { cart_id: cartId, order_id: "", line_id: "" }
      const { data } = await query().graph({
        entity: "cart",
        fields: ["payment_collection.payment_sessions.data"],
        filters: { id: cartId },
      })
      const cs =
        data[0].payment_collection.payment_sessions[0].data.checkout_session_id
      const ev = signedEvent("checkout.session.completed", stripe.markPaid(cs))
      for (let i = 0; i < deliveries; i++) {
        const r = await api.post(WEBHOOK_PATH, ev.payload, {
          ...ok,
          headers: {
            "content-type": "application/json",
            "stripe-signature": ev.header,
          },
          transformRequest: [(d: unknown) => d],
        })
        expect(r.status).toBe(200)
      }
      const [{ order_id }] = await waitFor(async () => {
        const rows = await ordersForCart(container, cartId)
        return rows.length ? rows : null
      })
      // Captured by the webhook path.
      const order = await waitFor(async () => {
        const { data: o } = await query().graph({
          entity: "order",
          fields: [
            "id",
            "customer_id",
            "email",
            "items.id",
            "payment_collections.status",
            "payment_collections.payments.captured_at",
          ],
          filters: { id: order_id },
        })
        // The report counts only a completed collection with a captured
        // payment; the collection status settles just after the capture, so
        // wait for both here and the report poll below cannot race it.
        const pc = o[0]?.payment_collections?.[0]
        return pc?.status === "completed" && pc?.payments?.[0]?.captured_at
          ? o[0]
          : null
      })
      secret.push(order_id, order.items[0].id, order.email)
      if (order.customer_id) secret.push(order.customer_id)
      return { cart_id: cartId, order_id, line_id: order.items[0].id as string }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const { data: v } = await query().graph({
        entity: "product_variant",
        fields: ["id", "product_id"],
        filters: { sku: SKU },
      })
      variant_id = v[0].id
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "measurement-carts@example.test" })
      user_id = user.id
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
      const created = await storeSetup(container).createStore({
        name: "Cart counts store",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://carts.example.test",
        stock_location_id: seed.stock_location_id,
      })
      store = created.store as typeof store
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: store.sales_channel_id, add: [v[0].product_id] },
      })
      await storeSetup(container).setStorePrices(store.id, [
        { variant_id, amount: 2499, currency: "eur" },
      ])
      const pk = created.store as unknown as { publishable_key_id: string }
      key = (
        await container
          .resolve(Modules.API_KEY)
          .listApiKeys({ id: pk.publishable_key_id })
      )[0].token
      // The paid order puts the product into the report.
      await placeOrder("nl", store.sales_channel_id, 1)
    })

    it("reads nothing with the switch off, then counts one cart once", async () => {
      // A cart where the product is added, raised and removed.
      const created = await api.post(
        "/store/carts",
        {
          region_id: seed.region_ids.nl,
          sales_channel_id: store.sales_channel_id,
          locale: "nl-NL",
        },
        store_()
      )
      const cartId = created.data.cart.id as string
      const add = await api.post(
        `/store/carts/${cartId}/line-items`,
        { variant_id, quantity: 1 },
        store_()
      )
      const line = add.data.cart.items[0].id as string
      await api.post(
        `/store/carts/${cartId}/line-items/${line}`,
        { quantity: 3 },
        store_()
      )
      await api.delete(`/store/carts/${cartId}/line-items/${line}`, store_())

      // Off (the default): the field says so and no cart is read.
      const off = await measure()
      expect(off.cart_counts).toEqual({ disabled: "cart_counts_disabled" })
      expect(JSON.stringify(off)).not.toContain(cartId)

      await storeSetup(container).setMeasurementCartCountsEnabled(
        store.id,
        true,
        { actor_type: "user", actor_id: user_id }
      )
      // The paid order reaches the report asynchronously (flaky in CI): wait.
      const on = await waitFor(async () => {
        const m = await measure()
        return m.products?.length ? m : null
      })
      const [p] = on.products
      const c = on.cart_counts.products[p.product_id]
      // The paid order's cart and the removed-line cart: two carts, once each.
      expect(c).toMatchObject({
        carts_with_product: 2,
        carts_label: "actual",
        checkout_starts: 1,
        checkout_starts_label: "estimated",
      })
      expect(JSON.stringify(on)).not.toContain(cartId)

      // B137-08 (IR-W2-139): another store's numbers for the same market and
      // period hold nothing of this store (positive control: `on` above).
      expect(on.products.length).toBeGreaterThan(0)
      const [other] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Measurement isolation B" }])
      const d = today()
      const r = await api.get(
        `/admin/ac/measurement/products?store_id=${other.id}&market=nl&from=${d}&to=${d}`,
        { ...ok, ...admin }
      )
      expect(r.status).toBe(200)
      expect(r.data.measurement.products).toEqual([])
      expect(JSON.stringify(r.data)).not.toContain(p.product_id)
      expect(JSON.stringify(r.data)).not.toContain(store.sales_channel_id)
    })
  },
})
