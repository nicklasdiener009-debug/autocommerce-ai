import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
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
import {
  seedDemo,
  type SeedResult,
  LEGACY_SHIPPING_OPTION_NAME,
  SHIPPING_OPTION_NAME,
} from "../../src/scripts/seed-demo"
import { shippingPriceMinor } from "../../src/lib/markets/shipping"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import { processPaymentWorkflow } from "@medusajs/medusa/core-flows"

/**
 * Integration tests for the first shopping journey backend
 * (first-shopping-journey.md section 10). Real Postgres and Redis; Stripe is
 * replaced by a local FIXTURE server and locally signed webhook events, so
 * these prove our code, not Stripe. Real Stripe test mode runs in CI E2E.
 */

applyTestEnv()
jest.setTimeout(120 * 1000)

const stripe = new StripeFixtureServer()

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

// Carts here ship to NL: the Stripe amount is goods plus the seeded D-045
// Standard shipping rate (free from the threshold), never a magic total.
const withShipping = (goodsMinor: number) =>
  goodsMinor + shippingPriceMinor("nl", goodsMinor)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    const logs: string[] = []
    const emitted: { name: string; data: any }[] = []

    const store = () => ({
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const ok = { validateStatus: () => true }
    const get = (path: string, headers: Record<string, string> = {}) =>
      api.get(path, { ...ok, headers: { ...store().headers, ...headers } })
    const post = (
      path: string,
      body: unknown = {},
      headers: Record<string, string> = {}
    ) =>
      api.post(path, body, {
        ...ok,
        headers: { ...store().headers, ...headers },
      })

    const deliver = (payload: string, header?: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          ...(header ? { "stripe-signature": header } : {}),
        },
        transformRequest: [(d: unknown) => d],
      })

    async function variantId(sku: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku },
      })
      return data[0].id as string
    }

    async function newCart(country: "nl" | "de" = "nl") {
      const res = await post("/store/carts", {
        region_id: seed.region_ids[country],
      })
      expect(res.status).toBe(200)
      return res.data.cart.id as string
    }

    /** A cart that passes every start-route rule. */
    async function readyCart(sku = "DEMO-MUG-STD", quantity = 2) {
      const cartId = await newCart("nl")
      const add = await post(`/store/carts/${cartId}/line-items`, {
        variant_id: await variantId(sku),
        quantity,
      })
      expect(add.status).toBe(200)
      const upd = await post(`/store/carts/${cartId}`, {
        email: TEST_EMAIL,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      expect(upd.status).toBe(200)
      const opts = await get(`/store/shipping-options?cart_id=${cartId}`)
      expect(opts.status).toBe(200)
      const option = opts.data.shipping_options[0]
      const sm = await post(`/store/carts/${cartId}/shipping-methods`, {
        option_id: option.id,
      })
      expect(sm.status).toBe(200)
      return cartId
    }

    async function start(cartId: string) {
      return post(`/store/ac/checkout/${cartId}/start`)
    }

    async function currentSession(cartId: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "cart",
        fields: [
          "payment_collection.payment_sessions.id",
          "payment_collection.payment_sessions.data",
          "payment_collection.payment_sessions.amount",
        ],
        filters: { id: cartId },
      })
      return data[0]?.payment_collection?.payment_sessions?.[0] as any
    }

    async function status(orderRef: string, token?: string) {
      return get(
        `/store/ac/orders/${orderRef}/status`,
        token ? { "x-ac-order-token": token } : {}
      )
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as any
      for (const level of ["info", "warn", "error", "debug"]) {
        const original = logger[level].bind(logger)
        logger[level] = (...args: unknown[]) => {
          logs.push(
            args
              .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
              .join(" ")
          )
          return original(...args)
        }
      }
      // Record emitted events (ac.payment.unreconciled, section 1.6).
      const bus = container.resolve(Modules.EVENT_BUS) as any
      const emit = bus.emit.bind(bus)
      bus.emit = async (msg: any, opts?: any) => {
        for (const m of [msg].flat()) {
          emitted.push({ name: m?.name, data: m?.data })
        }
        return emit(msg, opts)
      }
    })

    beforeEach(() => {
      stripe.reset()
      logs.length = 0
      emitted.length = 0
    })

    describe("seed", () => {
      it("runs twice with no duplicates", async () => {
        const again = await seedDemo(container)
        expect(again.created).toEqual({})
        expect(again.publishable_key).toBe(seed.publishable_key)
        const product = container.resolve(Modules.PRODUCT)
        const region = container.resolve(Modules.REGION)
        const sc = container.resolve(Modules.SALES_CHANNEL)
        const keys = container.resolve(Modules.API_KEY)
        const fulfillment = container.resolve(Modules.FULFILLMENT)
        expect(
          await product.listProducts({ handle: seed.product_handles })
        ).toHaveLength(8)
        expect(
          await region.listRegions({
            name: ["Nederland", "Deutschland"],
          } as never)
        ).toHaveLength(2)
        expect(
          await sc.listSalesChannels({ name: "AutoCommerce Demo" })
        ).toHaveLength(1)
        expect(
          (
            await keys.listApiKeys({ title: "AutoCommerce Demo storefront" })
          ).filter((k) => !k.revoked_at)
        ).toHaveLength(1)
        expect(
          await fulfillment.listShippingOptions({
            name: SHIPPING_OPTION_NAME,
          })
        ).toHaveLength(2)
        expect(
          await fulfillment.listShippingOptions({
            name: LEGACY_SHIPPING_OPTION_NAME,
          })
        ).toHaveLength(0)
        const translation = container.resolve(Modules.TRANSLATION) as any
        const all = await translation.listTranslations({}, { take: null })
        const keysSeen = new Set(
          all.map((t: any) => `${t.reference_id}|${t.locale_code}`)
        )
        expect(keysSeen.size).toBe(all.length)
      })
    })

    describe("checkout start", () => {
      it("creates a Checkout Session bound to the Medusa session and amount", async () => {
        const cartId = await readyCart()
        const res = await start(cartId)
        expect(res.status).toBe(200)
        expect(Object.keys(res.data).sort()).toEqual([
          "access_token",
          "checkout_url",
          "order_ref",
        ])
        expect(res.data.order_ref).toMatch(/^[A-Za-z0-9_-]{22}$/)
        expect(res.data.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/)

        const ps = await currentSession(cartId)
        const cs = stripe.mustGet(ps.data.checkout_session_id)
        expect(res.data.checkout_url).toBe(cs.url)
        expect(cs.metadata).toEqual({
          session_id: ps.id,
          amount_cents: String(withShipping(2590)),
          order_ref: res.data.order_ref,
        })
        expect(cs.amount_total).toBe(withShipping(2590))
        expect(cs.currency).toBe("eur")
        expect(cs.locale).toBe("nl")
        expect(cs.client_reference_id).toBe(res.data.order_ref)
        expect(cs.success_url).toBe(
          `http://localhost:8000/nl/checkout/return?ref=${res.data.order_ref}`
        )
        expect(cs.success_url).not.toContain(cartId)
        const minutes = (cs.expires_at - Date.now() / 1000) / 60
        expect(minutes).toBeGreaterThan(30)
        expect(minutes).toBeLessThanOrEqual(31.1)
        expect(ps.data.email).toBeUndefined()
        const create = stripe.calls.find(
          (c) => c.path === "/v1/checkout/sessions"
        )
        expect(create?.idempotencyKey).toBe(
          `ac-checkout:${ps.id}:${withShipping(2590)}`
        )
      })
    })

    describe("catalogue visibility", () => {
      it("never shows the draft product and translates by exact locale", async () => {
        const nl = await get(
          `/store/products?region_id=${seed.region_ids.nl}&limit=50`,
          {
            "x-medusa-locale": "nl-NL",
          }
        )
        expect(nl.status).toBe(200)
        const handles = nl.data.products.map((p: any) => p.handle)
        expect(handles).not.toContain("demo-poster")
        expect(handles.sort()).toEqual(
          seed.product_handles.filter((h) => h !== "demo-poster").sort()
        )
        expect(
          nl.data.products.find((p: any) => p.handle === "demo-mug").title
        ).toBe("Demo-mok")
        const de = await get(
          `/store/products?handle=demo-mug&region_id=${seed.region_ids.de}`,
          {
            "x-medusa-locale": "de-DE",
          }
        )
        expect(de.data.products[0].title).toBe("Demo-Tasse")
        const draft = await get(`/store/products?handle=demo-poster`)
        expect(draft.data.products).toHaveLength(0)
      })

      it("rejects out-of-stock, draft and unpriced variants", async () => {
        const cartId = await newCart()
        const oos = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-TEE-L-WHT"),
          quantity: 1,
        })
        expect(oos.status).toBeGreaterThanOrEqual(400)

        const draft = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-POSTER-STD"),
          quantity: 1,
        })
        expect(draft.status).toBeGreaterThanOrEqual(400)

        const { createProductsWorkflow } =
          await import("@medusajs/medusa/core-flows")
        await createProductsWorkflow(container).run({
          input: {
            products: [
              {
                title: "Unpriced",
                handle: "test-unpriced",
                status: "published",
                sales_channels: [{ id: seed.sales_channel_id }],
                options: [{ title: "A", values: ["a"] }],
                variants: [
                  {
                    title: "a",
                    sku: "TEST-UNPRICED",
                    manage_inventory: false,
                    options: { A: "a" },
                    prices: [],
                  },
                ],
              },
            ],
          },
        })
        const unpriced = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("TEST-UNPRICED"),
          quantity: 1,
        })
        expect(unpriced.status).toBeGreaterThanOrEqual(400)
        const cart = await get(`/store/carts/${cartId}`)
        expect(cart.data.cart.items).toHaveLength(0)
      })
    })

    describe("cart hardening", () => {
      it("ignores or rejects a price in the request body", async () => {
        const cartId = await newCart()
        const res = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-MUG-STD"),
          quantity: 1,
          unit_price: 0.01,
        })
        const cart = await get(`/store/carts/${cartId}`)
        if (res.status === 200) {
          expect(cart.data.cart.items[0].unit_price).toBe(12.95)
        } else {
          expect(res.status).toBe(400)
          expect(cart.data.cart.items).toHaveLength(0)
        }
      })

      it("rejects metadata in cart and line-item bodies", async () => {
        const create = await post("/store/carts", {
          region_id: seed.region_ids.nl,
          metadata: { x: 1 },
        })
        expect(create.status).toBe(400)
        expect(create.data.code).toBe("metadata_not_allowed")
        const cartId = await newCart()
        const upd = await post(`/store/carts/${cartId}`, {
          metadata: { ac: "x" },
        })
        expect(upd.status).toBe(400)
        const nested = await post(`/store/carts/${cartId}`, {
          shipping_address: { ...NL_ADDRESS, metadata: { a: 1 } },
        })
        expect(nested.status).toBe(400)
        const line = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-MUG-STD"),
          quantity: 1,
          metadata: { a: 1 },
        })
        expect(line.status).toBe(400)
      })

      it("enforces 1 to 10 per line", async () => {
        const cartId = await newCart()
        const vid = await variantId("DEMO-MUG-STD")
        for (const quantity of [0, 11, 1.5, "2", -1]) {
          const res = await post(`/store/carts/${cartId}/line-items`, {
            variant_id: vid,
            quantity,
          })
          expect(res.status).toBe(400)
        }
        const eleven = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: vid,
          quantity: 11,
        })
        expect(eleven.data.code).toBe("invalid_quantity")
        expect(
          (await get(`/store/carts/${cartId}`)).data.cart.items
        ).toHaveLength(0)
        expect(
          (
            await post(`/store/carts/${cartId}/line-items`, {
              variant_id: vid,
              quantity: 10,
            })
          ).status
        ).toBe(200)
      })

      it("rejects a repeated addition that would take a line past ten", async () => {
        const cartId = await newCart()
        const path = `/store/carts/${cartId}/line-items`
        const variant_id = await variantId("DEMO-MUG-STD")
        expect((await post(path, { variant_id, quantity: 6 })).status).toBe(200)
        expect((await post(path, { variant_id, quantity: 4 })).status).toBe(200)
        const rejected = await post(path, { variant_id, quantity: 1 })
        expect(rejected.status).toBe(400)
        expect(rejected.data.code).toBe("invalid_quantity")

        const cart = await get(`/store/carts/${cartId}`)
        expect(cart.data.cart.items).toEqual([
          expect.objectContaining({ variant_id, quantity: 10 }),
        ])
      })

      it("allows only one concurrent addition into the final slot", async () => {
        const cartId = await newCart()
        const path = `/store/carts/${cartId}/line-items`
        const variant_id = await variantId("DEMO-MUG-STD")
        expect((await post(path, { variant_id, quantity: 9 })).status).toBe(200)
        const addOne = () => post(path, { variant_id, quantity: 1 })
        const results = await Promise.all([addOne(), addOne()])
        const statuses = results.map((result) => result.status).sort()
        expect(statuses).toEqual([200, 400])
        expect(results.find((r) => r.status === 400)?.data.code).toBe(
          "invalid_quantity"
        )

        const cart = await get(`/store/carts/${cartId}`)
        expect(cart.data.cart.items).toEqual([
          expect.objectContaining({ variant_id, quantity: 10 }),
        ])
      })

      it("keeps a metadata-distinct line separate when applying the cap", async () => {
        const cartId = await newCart()
        const path = `/store/carts/${cartId}/line-items`
        const variant_id = await variantId("DEMO-MUG-STD")
        const added = await post(path, { variant_id, quantity: 10 })
        expect(added.status).toBe(200)
        const lineId = added.data.cart.items[0].id
        await container.resolve(Modules.CART).updateLineItems(lineId, {
          metadata: { gift_wrap: true },
        })
        expect((await post(path, { variant_id, quantity: 1 })).status).toBe(200)

        const cart = await get(`/store/carts/${cartId}`)
        expect(cart.data.cart.items).toHaveLength(2)
        expect(cart.data.cart.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: lineId, quantity: 10 }),
            expect.objectContaining({ variant_id, quantity: 1 }),
          ])
        )
      })

      it("blocks store payment collection and session creation", async () => {
        const cartId = await readyCart()
        const pc = await post("/store/payment-collections", { cart_id: cartId })
        expect(pc.status).toBe(404)
        const ps = await post(
          "/store/payment-collections/pay_col_x/payment-sessions",
          {
            provider_id: "pp_stripe-checkout_stripe-checkout",
            data: { checkout_session_id: "cs_test_foreign" },
          }
        )
        expect(ps.status).toBe(404)
        expect(stripe.calls).toHaveLength(0)
      })

      it("blocks store cart completion; only the webhook completes carts (AG6-02)", async () => {
        const s = await startedCart()
        // Async method: complete + unpaid would authorize as pending.
        stripe.markAsyncFailed(s.csId)
        Object.assign(stripe.mustGet(s.csId), { payment_status: "unpaid" })
        stripe.paymentIntents.get(
          stripe.mustGet(s.csId).payment_intent!
        )!.status = "processing"
        const res = await post(`/store/carts/${s.cartId}/complete`)
        expect(res.status).toBe(404)
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        const fresh = await readyCart()
        expect((await post(`/store/carts/${fresh}/complete`)).status).toBe(404)
        expect(await ordersForCart(container, fresh)).toHaveLength(0)
      })
    })

    describe("checkout start validation codes", () => {
      async function expectCode(cartId: string, code: string) {
        const res = await start(cartId)
        expect({ status: res.status, code: res.data.code }).toEqual({
          status: 400,
          code,
        })
        expect(JSON.stringify(res.data)).not.toMatch(/at .*\.(ts|js):\d+/)
      }

      it("invalid_cart for unknown, malformed and empty carts", async () => {
        await expectCode("cart_01ZZZZZZZZZZZZZZZZZZZZZZZZ", "invalid_cart")
        await expectCode("not-a-cart", "invalid_cart")
        await expectCode(await newCart(), "invalid_cart")
      })

      it("missing_field, invalid_email, invalid_address, unsupported_country", async () => {
        const cartModule = container.resolve(Modules.CART)
        const cartId = await newCart()
        await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-MUG-STD"),
          quantity: 1,
        })
        await expectCode(cartId, "missing_field")
        await cartModule.updateCarts(cartId, { email: "not-an-email" })
        await expectCode(cartId, "invalid_email")
        await post(`/store/carts/${cartId}`, {
          email: TEST_EMAIL,
          shipping_address: { ...NL_ADDRESS, city: "" },
          billing_address: NL_ADDRESS,
        })
        await expectCode(cartId, "missing_field")
        await post(`/store/carts/${cartId}`, {
          shipping_address: { ...NL_ADDRESS, postal_code: "ABCDE" },
          billing_address: { ...NL_ADDRESS, postal_code: "ABCDE" },
        })
        await expectCode(cartId, "invalid_address")
        const cart = await cartModule.retrieveCart(cartId, {
          relations: ["shipping_address", "billing_address"],
        })
        await cartModule.updateAddresses([
          {
            id: cart.shipping_address!.id,
            country_code: "de",
            postal_code: "10115",
          },
          {
            id: cart.billing_address!.id,
            country_code: "de",
            postal_code: "10115",
          },
        ])
        await expectCode(cartId, "unsupported_country")
        await cartModule.updateAddresses([
          {
            id: cart.shipping_address!.id,
            country_code: "nl",
            postal_code: "1011 AB",
          },
          {
            id: cart.billing_address!.id,
            country_code: "nl",
            postal_code: "1011 AB",
            city: "Utrecht",
          },
        ])
        await expectCode(cartId, "invalid_address")
      })

      it("item_unavailable and no_shipping_method", async () => {
        const cartId = await newCart()
        await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-MUG-STD"),
          quantity: 2,
        })
        await post(`/store/carts/${cartId}`, {
          email: TEST_EMAIL,
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
        })
        await expectCode(cartId, "no_shipping_method")
        const opts = await get(`/store/shipping-options?cart_id=${cartId}`)
        await post(`/store/carts/${cartId}/shipping-methods`, {
          option_id: opts.data.shipping_options[0].id,
        })
        const inventory = container.resolve(Modules.INVENTORY)
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "product_variant",
          fields: ["inventory_items.inventory_item_id"],
          filters: { sku: "DEMO-MUG-STD" },
        })
        const itemId = (data[0] as any).inventory_items[0].inventory_item_id
        await inventory.updateInventoryLevels([
          {
            inventory_item_id: itemId,
            location_id: seed.stock_location_id,
            stocked_quantity: 1,
          },
        ])
        await expectCode(cartId, "item_unavailable")
        await inventory.updateInventoryLevels([
          {
            inventory_item_id: itemId,
            location_id: seed.stock_location_id,
            stocked_quantity: 50,
          },
        ])
        const product = container.resolve(Modules.PRODUCT)
        const [mug] = await product.listProducts({ handle: "demo-mug" })
        await product.updateProducts(mug.id, { status: "draft" })
        await expectCode(cartId, "item_unavailable")
      })

      it("cart_completed after the order exists", async () => {
        const { cartId, orderRef, token } = await paidOrder()
        const res = await start(cartId)
        expect(res.data.code).toBe("cart_completed")
        expect((await status(orderRef, token)).data.state).toBe("paid")
      })
    })

    describe("cart and checkout validation sweep (B169-05)", () => {
      const noStack = (data: unknown) =>
        expect(JSON.stringify(data)).not.toMatch(/at .*\.(ts|js):\d+/)

      it("start ignores price, currency, amount and idempotency input in the request", async () => {
        const cartId = await readyCart()
        const first = await post(
          `/store/ac/checkout/${cartId}/start`,
          { amount: 1, total: 1, unit_price: 1, currency_code: "usd" },
          { "idempotency-key": "same-key" }
        )
        expect(first.status).toBe(200)
        const sessionAmount = (await currentSession(cartId)).amount
        const again = await post(
          `/store/ac/checkout/${cartId}/start`,
          { amount: 1 },
          { "idempotency-key": "same-key" }
        )
        expect(again.status).toBe(200)
        expect(again.data.order_ref).toBe(first.data.order_ref)
        const session = await currentSession(cartId)
        expect(session.amount).toBe(sessionAmount)
        expect(Number(session.amount)).toBeGreaterThan(1)
      })

      it("two submits at once never answer 5xx and share one order_ref", async () => {
        const cartId = await readyCart()
        const [a, b] = await Promise.all([start(cartId), start(cartId)])
        for (const r of [a, b]) {
          expect([200, 409, 429]).toContain(r.status)
          noStack(r.data)
        }
        const okRes = [a, b].filter((r) => r.status === 200)
        expect(okRes.length).toBeGreaterThanOrEqual(1)
        if (okRes.length === 2) {
          expect(okRes[0].data.order_ref).toBe(okRes[1].data.order_ref)
        }
      })

      it("a cart whose currency is not eur is refused as unsupported_country", async () => {
        const cartId = await readyCart()
        await container
          .resolve(Modules.CART)
          .updateCarts(cartId, { currency_code: "usd" })
        const res = await start(cartId)
        expect({ status: res.status, code: res.data.code }).toEqual({
          status: 400,
          code: "unsupported_country",
        })
      })

      it("a tampered promotion code gets a clean 4xx, never a 5xx or a stack", async () => {
        const cartId = await readyCart()
        for (const code of [
          "NOPE-CODE",
          "'; DROP TABLE cart;--",
          "x".repeat(500),
          "",
        ]) {
          const r = await post(`/store/carts/${cartId}/promotions`, {
            promo_codes: [code],
          })
          expect(r.status).toBeGreaterThanOrEqual(400)
          expect(r.status).toBeLessThan(500)
          noStack(r.data)
        }
        for (const body of [{}, { promo_codes: "A" }, { promo_codes: [1] }]) {
          const r = await post(`/store/carts/${cartId}/promotions`, body)
          expect(r.status).toBeGreaterThanOrEqual(400)
          expect(r.status).toBeLessThan(500)
        }
        expect(
          (await get(`/store/carts/${cartId}`)).data.cart.items.length
        ).toBeGreaterThan(0)
      })

      it("a quantity above the stock is refused at add with a 4xx and an empty cart", async () => {
        const inventory = container.resolve(Modules.INVENTORY)
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "product_variant",
          fields: ["inventory_items.inventory_item_id"],
          filters: { sku: "DEMO-MUG-STD" },
        })
        const itemId = (data[0] as any).inventory_items[0].inventory_item_id
        const level = (stocked: number) =>
          inventory.updateInventoryLevels([
            {
              inventory_item_id: itemId,
              location_id: seed.stock_location_id,
              stocked_quantity: stocked,
            },
          ])
        await level(3)
        try {
          const cartId = await newCart()
          const r = await post(`/store/carts/${cartId}/line-items`, {
            variant_id: await variantId("DEMO-MUG-STD"),
            quantity: 10,
          })
          expect(r.status).toBeGreaterThanOrEqual(400)
          expect(r.status).toBeLessThan(500)
          noStack(r.data)
          expect(
            (await get(`/store/carts/${cartId}`)).data.cart.items
          ).toHaveLength(0)
        } finally {
          await level(50)
        }
      })

      it("malformed cart ids answer 400 invalid_cart", async () => {
        for (const id of [
          "cart_",
          "cart_%00",
          "cart_01ZZ'--",
          "a".repeat(300),
        ]) {
          const r = await start(id)
          expect(r.status).toBe(400)
          expect(r.data.code).toBe("invalid_cart")
        }
      })
    })

    describe("checkout start reuse and cart changes", () => {
      it("reuses the open session on a repeat call and rotates the token", async () => {
        const cartId = await readyCart()
        const first = await start(cartId)
        const second = await start(cartId)
        expect(second.data.checkout_url).toBe(first.data.checkout_url)
        expect(second.data.order_ref).toBe(first.data.order_ref)
        expect(second.data.access_token).not.toBe(first.data.access_token)
        expect(
          stripe.calls.filter((c) => c.path === "/v1/checkout/sessions")
        ).toHaveLength(1)
        expect(
          (await status(first.data.order_ref, first.data.access_token)).status
        ).toBe(404)
        expect(
          (await status(second.data.order_ref, second.data.access_token)).data
            .state
        ).toBe("pending")
      })

      it("expires the old Checkout Session when the cart changes; a late paid webhook is orphaned", async () => {
        const cartId = await readyCart()
        const first = await start(cartId)
        const oldPs = await currentSession(cartId)
        const oldCs = oldPs.data.checkout_session_id
        await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-CAP-STD"),
          quantity: 1,
        })
        expect(
          stripe.calls.some(
            (c) => c.path === `/v1/checkout/sessions/${oldCs}/expire`
          )
        ).toBe(true)
        expect(stripe.mustGet(oldCs).status).toBe("expired")
        const st = await status(first.data.order_ref, first.data.access_token)
        expect(st.data.state).toBe("canceled")

        // A paid event for the deleted session (e.g. a race): logged, no order.
        const paid = {
          ...stripe.mustGet(oldCs),
          status: "complete" as const,
          payment_status: "paid" as const,
        }
        const { payload, header } = signedEvent(
          "checkout.session.completed",
          paid
        )
        const res = await deliver(payload, header)
        expect(res.status).toBe(200)
        expect(logs.some((l) => l.includes("payment.orphaned"))).toBe(true)
        await new Promise((r) => setTimeout(r, 1000))
        expect(await ordersForCart(container, cartId)).toHaveLength(0)

        const second = await start(cartId)
        expect(second.status).toBe(200)
        expect(second.data.checkout_url).not.toBe(first.data.checkout_url)
        expect(
          stripe.mustGet(
            (await currentSession(cartId)).data.checkout_session_id
          ).amount_total
        ).toBe(withShipping(2590 + 1700))
      })

      it("a failed start leaves the previous token valid (B-03)", async () => {
        const cartId = await readyCart()
        const first = await start(cartId)
        expect(first.status).toBe(200)
        // Cart change: the old Checkout Session is expired and its Medusa
        // session deleted, so the next start must create a new one.
        await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-CAP-STD"),
          quantity: 1,
        })
        stripe.failCreates = 1
        const failed = await start(cartId)
        expect(failed.status).toBeGreaterThanOrEqual(400)
        expect(failed.data.access_token).toBeUndefined()
        const still = await status(
          first.data.order_ref,
          first.data.access_token
        )
        expect(still.status).toBe(200)

        const second = await start(cartId)
        expect(second.status).toBe(200)
        expect(second.data.order_ref).toBe(first.data.order_ref)
        expect(
          (await status(first.data.order_ref, first.data.access_token)).status
        ).toBe(404)
        expect(
          (await status(second.data.order_ref, second.data.access_token)).status
        ).toBe(200)
      })

      it("throttles start per cart: the 11th call in a minute is 429 (B-04)", async () => {
        const cartId = await readyCart()
        for (let i = 0; i < 10; i++) {
          expect((await start(cartId)).status).toBe(200)
        }
        const over = await start(cartId)
        expect(over.status).toBe(429)
        expect(over.data).toEqual({
          code: "rate_limited",
          message: "Too many requests",
        })
        const retryAfter = Number(over.headers["retry-after"])
        expect(retryAfter).toBeGreaterThanOrEqual(1)
        expect(retryAfter).toBeLessThanOrEqual(60)
        // Another cart is not affected.
        expect((await start(await readyCart())).status).toBe(200)
      })

      it("start answers 409 payment_pending when the paid session would be replaced (AG6-06)", async () => {
        const cartId = await readyCart()
        const first = await start(cartId)
        const ps = await currentSession(cartId)
        stripe.markPaid(ps.data.checkout_session_id)
        // Change the total without the store API (which refuses), so start
        // has to refresh the payment collection and delete the paid session.
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "cart",
          fields: ["items.id"],
          filters: { id: cartId },
        })
        const lineId = (data[0] as any).items[0].id as string
        await container
          .resolve(Modules.CART)
          .updateLineItems(lineId, { quantity: 3 })
        const res = await start(cartId)
        expect(res.status).toBe(409)
        expect(res.data.code).toBe("payment_pending")
        expect(res.data.access_token).toBeUndefined()
        expect((await currentSession(cartId)).id).toBe(ps.id)
        expect(
          (await status(first.data.order_ref, first.data.access_token)).status
        ).toBe(200)
      })

      it("refuses to replace a session that Stripe already shows as paid", async () => {
        const cartId = await readyCart()
        await start(cartId)
        const ps = await currentSession(cartId)
        stripe.markPaid(ps.data.checkout_session_id)
        const add = await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-CAP-STD"),
          quantity: 1,
        })
        expect(add.status).toBeGreaterThanOrEqual(400)
        expect((await currentSession(cartId)).id).toBe(ps.id)
      })
    })

    describe("checkout start refuses an outdated line price", () => {
      type Price = { amount: number; min_quantity?: number }

      /** An ordinary price edit, as the admin does it (replaces all prices). */
      async function setPrices(sku: string, prices: Price[]) {
        const { updateProductVariantsWorkflow } =
          await import("@medusajs/medusa/core-flows")
        await updateProductVariantsWorkflow(container).run({
          input: {
            product_variants: [
              {
                id: await variantId(sku),
                prices: prices.map((p) => ({ currency_code: "eur", ...p })),
              },
            ],
          },
        })
      }

      async function cartLines(cartId: string) {
        const { items } = (await get(`/store/carts/${cartId}`)).data.cart
        return Object.fromEntries(
          items.map((i: any) => [i.variant_sku, i.unit_price])
        )
      }

      const sessionCreates = () =>
        stripe.calls.filter((c) => c.path === "/v1/checkout/sessions")

      it("409 price_changed, no Stripe session; the repriced cart then starts", async () => {
        const cartId = await readyCart()
        await setPrices("DEMO-MUG-STD", [{ amount: 14.95 }])
        expect(await cartLines(cartId)).toEqual({ "DEMO-MUG-STD": 12.95 })

        const refused = await start(cartId)
        expect(refused.status).toBe(409)
        expect(Object.keys(refused.data).sort()).toEqual(["code", "message"])
        expect(refused.data.code).toBe("price_changed")
        expect(refused.data.message).not.toMatch(/\d/)
        expect(sessionCreates()).toHaveLength(0)
        expect(await cartLines(cartId)).toEqual({ "DEMO-MUG-STD": 14.95 })

        expect((await start(cartId)).status).toBe(200)
        const ps = await currentSession(cartId)
        expect(stripe.mustGet(ps.data.checkout_session_id).amount_total).toBe(
          withShipping(2990)
        )
      })

      it("expires the open Checkout Session at the old price", async () => {
        const cartId = await readyCart()
        expect((await start(cartId)).status).toBe(200)
        const oldCs = (await currentSession(cartId)).data.checkout_session_id
        await setPrices("DEMO-MUG-STD", [{ amount: 9.95 }])

        expect((await start(cartId)).data.code).toBe("price_changed")
        expect(stripe.mustGet(oldCs).status).toBe("expired")
        expect(await currentSession(cartId)).toBeUndefined()
        expect(sessionCreates()).toHaveLength(1)

        expect((await start(cartId)).status).toBe(200)
        const ps = await currentSession(cartId)
        expect(ps.data.checkout_session_id).not.toBe(oldCs)
        expect(stripe.mustGet(ps.data.checkout_session_id).amount_total).toBe(
          withShipping(1990)
        )
      })

      it("expires it too when two changes keep the total the same", async () => {
        const cartId = await readyCart("DEMO-MUG-STD", 1)
        await post(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId("DEMO-CAP-STD"),
          quantity: 1,
        })
        expect((await start(cartId)).status).toBe(200)
        const oldCs = (await currentSession(cartId)).data.checkout_session_id
        await setPrices("DEMO-MUG-STD", [{ amount: 13.95 }])
        await setPrices("DEMO-CAP-STD", [{ amount: 16 }])

        expect((await start(cartId)).data.code).toBe("price_changed")
        expect(stripe.mustGet(oldCs).status).toBe("expired")
        expect(await cartLines(cartId)).toEqual({
          "DEMO-MUG-STD": 13.95,
          "DEMO-CAP-STD": 16,
        })
        expect((await start(cartId)).status).toBe(200)
      })

      it("a paid session stays: 409 payment_pending, cart not repriced", async () => {
        const cartId = await readyCart()
        await start(cartId)
        const ps = await currentSession(cartId)
        stripe.markPaid(ps.data.checkout_session_id)
        await setPrices("DEMO-MUG-STD", [{ amount: 14.95 }])

        const res = await start(cartId)
        expect(res.status).toBe(409)
        expect(res.data.code).toBe("payment_pending")
        expect((await currentSession(cartId)).id).toBe(ps.id)
        expect(await cartLines(cartId)).toEqual({ "DEMO-MUG-STD": 12.95 })
      })

      it("accepts a quantity tier price", async () => {
        await setPrices("DEMO-MUG-STD", [
          { amount: 12.95 },
          { amount: 11.95, min_quantity: 2 },
        ])
        const cartId = await readyCart("DEMO-MUG-STD", 2)
        // Pins the precondition: the line really has the tier price.
        expect(await cartLines(cartId)).toEqual({ "DEMO-MUG-STD": 11.95 })
        expect((await start(cartId)).status).toBe(200)
      })

      it("accepts the price of the customer's group", async () => {
        const customers = container.resolve(Modules.CUSTOMER)
        // The guest customer Medusa finds by email when the cart gets it.
        const customer = await customers.createCustomers({ email: TEST_EMAIL })
        const group = await customers.createCustomerGroups({ name: "Test" })
        await customers.addCustomerToGroup({
          customer_id: customer.id,
          customer_group_id: group.id,
        })
        const { createPriceListsWorkflow } =
          await import("@medusajs/medusa/core-flows")
        await createPriceListsWorkflow(container).run({
          input: {
            price_lists_data: [
              {
                title: "Group price",
                description: "Test",
                status: "active",
                type: "override",
                rules: { "customer.groups.id": [group.id] },
                prices: [
                  {
                    variant_id: await variantId("DEMO-MUG-STD"),
                    currency_code: "eur",
                    amount: 10,
                  },
                ],
              },
            ],
          } as never,
        })
        const cartId = await readyCart()
        expect(await cartLines(cartId)).toEqual({ "DEMO-MUG-STD": 10 })
        expect((await start(cartId)).status).toBe(200)
      })

      async function changeLine(cartId: string, data: object) {
        const { items } = (await get(`/store/carts/${cartId}`)).data.cart
        await container
          .resolve(Modules.CART)
          .updateLineItems(items[0].id, data as never)
      }

      it("refuses a custom-price line as item_unavailable", async () => {
        const cartId = await readyCart()
        await changeLine(cartId, { unit_price: 1, is_custom_price: true })
        const res = await start(cartId)
        expect(res.status).toBe(400)
        expect(res.data.code).toBe("item_unavailable")
        expect(sessionCreates()).toHaveLength(0)
      })

      it("refuses an outdated VAT basis once, then starts", async () => {
        const cartId = await readyCart()
        await changeLine(cartId, { is_tax_inclusive: false })
        expect((await start(cartId)).data.code).toBe("price_changed")
        expect((await start(cartId)).status).toBe(200)
        const ps = await currentSession(cartId)
        expect(stripe.mustGet(ps.data.checkout_session_id).amount_total).toBe(
          withShipping(2590)
        )
      })

      it("accepts a price list price that only this sales channel has", async () => {
        const { createPriceListsWorkflow } =
          await import("@medusajs/medusa/core-flows")
        await createPriceListsWorkflow(container).run({
          input: {
            price_lists_data: [
              {
                title: "Store price",
                description: "Test",
                status: "active",
                type: "override",
                rules: { sales_channel_id: [seed.sales_channel_id] },
                prices: [
                  {
                    variant_id: await variantId("DEMO-MUG-STD"),
                    currency_code: "eur",
                    amount: 25,
                  },
                ],
              },
            ],
          } as never,
        })
        const cartId = await readyCart()
        expect(await cartLines(cartId)).toEqual({ "DEMO-MUG-STD": 25 })
        expect((await start(cartId)).status).toBe(200)
      })
    })

    async function startedCart() {
      const cartId = await readyCart()
      const res = await start(cartId)
      expect(res.status).toBe(200)
      const ps = await currentSession(cartId)
      return {
        cartId,
        orderRef: res.data.order_ref as string,
        token: res.data.access_token as string,
        ps,
        csId: ps.data.checkout_session_id as string,
      }
    }

    async function paidOrder() {
      const s = await startedCart()
      const session = stripe.markPaid(s.csId)
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      const res = await deliver(payload, header)
      expect(res.status).toBe(200)
      await waitFor(
        async () => (await ordersForCart(container, s.cartId)).length > 0
      )
      await waitFor(
        async () => (await status(s.orderRef, s.token)).data.state === "paid"
      )
      return s
    }

    describe("webhook", () => {
      it("paid but not completable becomes needs_attention after the threshold (AG6-01)", async () => {
        const s = await startedCart()
        // Stock race: the item sells out between start and payment, so
        // Medusa cannot complete the cart after capture.
        const inventory = container.resolve(Modules.INVENTORY)
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "product_variant",
          fields: ["inventory_items.inventory_item_id"],
          filters: { sku: "DEMO-MUG-STD" },
        })
        const itemId = (data[0] as any).inventory_items[0].inventory_item_id
        await inventory.updateInventoryLevels([
          {
            inventory_item_id: itemId,
            location_id: seed.stock_location_id,
            stocked_quantity: 0,
          },
        ])
        const session = stripe.markPaid(s.csId)
        const { payload, header } = signedEvent(
          "checkout.session.completed",
          session
        )
        expect((await deliver(payload, header)).status).toBe(200)
        await new Promise((r) => setTimeout(r, 4000))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)

        // Within the default 10 minutes: still pending, nothing logged.
        expect((await status(s.orderRef, s.token)).data).toEqual({
          state: "pending",
        })
        expect(logs.some((l) => l.includes("payment.unreconciled"))).toBe(false)

        const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
        process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
        try {
          const st = await status(s.orderRef, s.token)
          expect(st.status).toBe(200)
          expect(st.data).toEqual({ state: "needs_attention" })
        } finally {
          if (previous === undefined) {
            delete process.env.PAYMENT_UNRECONCILED_MINUTES
          } else {
            process.env.PAYMENT_UNRECONCILED_MINUTES = previous
          }
        }
        // Polled again: still one marker, one event (section 1.6).
        process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
        try {
          expect((await status(s.orderRef, s.token)).data).toEqual({
            state: "needs_attention",
          })
        } finally {
          if (previous === undefined) {
            delete process.env.PAYMENT_UNRECONCILED_MINUTES
          } else {
            process.env.PAYMENT_UNRECONCILED_MINUTES = previous
          }
        }
        expect((await accessRecord(s.cartId)).attention_reason).toBe(
          "unreconciled"
        )
        expect(unreconciledEvents(s.cartId)).toEqual([
          {
            name: "ac.payment.unreconciled",
            data: { cart_id: s.cartId, payment_session_id: s.ps.id },
          },
        ])
        const line = logs.find((l) => l.includes("payment.unreconciled"))
        expect(line).toBeDefined()
        expect(line).toContain(s.cartId)
        expect(line).not.toContain(TEST_EMAIL)
        expect(line).not.toContain(s.token)
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
      })

      it("a signed checkout.session.completed creates exactly one paid order", async () => {
        const s = await paidOrder()
        expect(await ordersForCart(container, s.cartId)).toHaveLength(1)
        const st = await status(s.orderRef, s.token)
        expect(st.status).toBe(200)
        expect(st.data.state).toBe("paid")
        const order = st.data.order
        expect(order.total).toBe(withShipping(2590) / 100)
        expect(order.currency_code).toBe("eur")
        expect(order.email).toBe("g***@example.com")
        expect(order.items[0]).toMatchObject({
          quantity: 2,
          unit_price: 12.95,
          total: 25.9,
        })
        expect(order.shipping_address).toEqual({
          name: "Testa Klant",
          city: "Amsterdam",
          country_code: "nl",
        })
        expect(JSON.stringify(st.data)).not.toContain("Teststraat")
        expect(JSON.stringify(st.data)).not.toContain(TEST_EMAIL)
        expect(order.tax_total).toBeGreaterThan(0)
        // processed event recorded
        const oa = container.resolve(ORDER_ACCESS_MODULE) as any
        expect(await oa.listProcessedStripeEvents({})).toHaveLength(1)
      })

      it("duplicate and concurrent deliveries still make one order", async () => {
        const s = await startedCart()
        const session = stripe.markPaid(s.csId)
        const completed = signedEvent("checkout.session.completed", session)
        const asyncOk = signedEvent(
          "checkout.session.async_payment_succeeded",
          session
        )
        const results = await Promise.all([
          ...Array.from({ length: 5 }, () =>
            deliver(completed.payload, completed.header)
          ),
          deliver(asyncOk.payload, asyncOk.header),
          deliver(asyncOk.payload, asyncOk.header),
        ])
        expect(results.every((r) => r.status === 200)).toBe(true)
        expect(results.filter((r) => r.data?.duplicate === true)).toHaveLength(
          5
        )
        await waitFor(
          async () => (await status(s.orderRef, s.token)).data.state === "paid"
        )
        await new Promise((r) => setTimeout(r, 1500))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(1)
        // a later redelivery is acknowledged and ignored
        const again = await deliver(completed.payload, completed.header)
        expect(again.data.duplicate).toBe(true)
        expect(await ordersForCart(container, s.cartId)).toHaveLength(1)
      })

      it("bad or missing signature is 400 and changes nothing", async () => {
        const s = await startedCart()
        const session = stripe.markPaid(s.csId)
        const good = signedEvent("checkout.session.completed", session)
        const forged = signedEvent("checkout.session.completed", session, {
          secret: "whsec_wrong",
        })
        expect((await deliver(forged.payload, forged.header)).status).toBe(400)
        expect((await deliver(good.payload)).status).toBe(400)
        // Tamper with the signed body (amount down to 1 cent) under the
        // genuine header; the body must really differ, or this checks nothing.
        const body = JSON.parse(good.payload)
        expect(body.data.object.amount_total).toBe(withShipping(2590))
        body.data.object.amount_total = 1
        const tampered = JSON.stringify(body)
        expect(tampered).not.toBe(good.payload)
        expect((await deliver(tampered, good.header)).status).toBe(400)
        const old = signedEvent("checkout.session.completed", session, {
          timestamp: Math.floor(Date.now() / 1000) - 600,
        })
        expect((await deliver(old.payload, old.header)).status).toBe(400)
        await new Promise((r) => setTimeout(r, 1000))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        const oa = container.resolve(ORDER_ACCESS_MODULE) as any
        expect(await oa.listProcessedStripeEvents({})).toHaveLength(0)
        expect((await status(s.orderRef, s.token)).data.state).toBe("pending")
        // the genuine event still works afterwards
        expect((await deliver(good.payload, good.header)).status).toBe(200)
        await waitFor(
          async () => (await ordersForCart(container, s.cartId)).length === 1
        )
      })

      it("amount mismatch is never paid", async () => {
        const s = await startedCart()
        // Stripe-side mismatch: amount_total differs from metadata.amount_cents
        const tampered = {
          ...stripe.mustGet(s.csId),
          status: "complete" as const,
          payment_status: "paid" as const,
          amount_total: 1,
        }
        const e1 = signedEvent("checkout.session.completed", tampered)
        expect((await deliver(e1.payload, e1.header)).status).toBe(200)
        // Medusa-side mismatch: consistent metadata, but not the Medusa amount
        const other = {
          ...tampered,
          amount_total: 100,
          metadata: { ...tampered.metadata, amount_cents: "100" },
        }
        const e2 = signedEvent("checkout.session.completed", other)
        expect((await deliver(e2.payload, e2.header)).status).toBe(200)
        // livemode event
        const live = signedEvent("checkout.session.completed", {
          ...tampered,
          amount_total: withShipping(2590),
          livemode: true,
        })
        expect((await deliver(live.payload, live.header)).status).toBe(200)
        await new Promise((r) => setTimeout(r, 1500))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        expect(logs.some((l) => l.includes("payment.amount_mismatch"))).toBe(
          true
        )
        expect((await status(s.orderRef, s.token)).data.state).toBe("pending")
      })

      it("failed and expired are never paid", async () => {
        const a = await startedCart()
        const failed = stripe.markAsyncFailed(a.csId)
        const ef = signedEvent("checkout.session.async_payment_failed", failed)
        expect((await deliver(ef.payload, ef.header)).status).toBe(200)

        const b = await startedCart()
        stripe.markExpired(b.csId)
        const ee = signedEvent(
          "checkout.session.expired",
          stripe.mustGet(b.csId)
        )
        expect((await deliver(ee.payload, ee.header)).status).toBe(200)

        await new Promise((r) => setTimeout(r, 1500))
        expect(await ordersForCart(container, a.cartId)).toHaveLength(0)
        expect(await ordersForCart(container, b.cartId)).toHaveLength(0)
        expect((await status(a.orderRef, a.token)).data).toEqual({
          state: "failed",
        })
        expect((await status(b.orderRef, b.token)).data).toEqual({
          state: "expired",
        })
      })

      it("logs carry identifiers only", async () => {
        await paidOrder()
        const joined = logs.join("\n")
        expect(joined).toContain("webhook.accepted")
        for (const secretish of [
          TEST_EMAIL,
          "Teststraat",
          "1011 AB",
          "Klant",
          "sk_test_fixture",
          "whsec_fixture",
          "access_token",
        ]) {
          expect(joined).not.toContain(secretish)
        }
      })
    })

    const unreconciledEvents = (cartId: string) =>
      emitted.filter(
        (e) =>
          e.name === "ac.payment.unreconciled" && e.data?.cart_id === cartId
      )

    async function accessRecord(cartId: string) {
      const oa = container.resolve(ORDER_ACCESS_MODULE) as any
      const [r] = await oa.listOrderAccesses({ cart_id: cartId })
      return r
    }

    /** Pays the current session at the fixture and delivers the webhook. */
    async function payAndDeliver(csId: string) {
      const session = stripe.markPaid(csId)
      const ev = signedEvent("checkout.session.completed", session)
      const res = await deliver(ev.payload, ev.header)
      return { res, ev }
    }

    describe("cart binding (AG6-03)", () => {
      it("binds the validated cart to the session at start", async () => {
        const s = await startedCart()
        const r = await accessRecord(s.cartId)
        expect(r.binding_hash).toMatch(/^[0-9a-f]{64}$/)
        expect(r.bound_session_id).toBe(s.ps.id)
        expect(r.attention_reason).toBeNull()
        expect(JSON.stringify(r)).not.toContain(TEST_EMAIL)
      })

      it("an email edit that keeps the total, then paying the old session: no order, needs_attention", async () => {
        const s = await startedCart()
        const edit = await post(`/store/carts/${s.cartId}`, {
          email: "someone.else@example.com",
        })
        expect(edit.status).toBe(200)
        // Same total, so Medusa kept the session. Since B126-05 the edit
        // expired it at Stripe first, so a real shopper can no longer pay it;
        // the paid event below stands for one that slipped through anyway
        // (defence in depth: the AG6-03 binding still holds the cart).
        expect((await currentSession(s.cartId)).id).toBe(s.ps.id)
        expect(stripe.mustGet(s.csId).status).toBe("expired")

        const { res } = await payAndDeliver(s.csId)
        expect(res.status).toBe(200)
        await new Promise((r) => setTimeout(r, 1500))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        const line = logs.find((l) => l.includes("payment.binding_mismatch"))
        expect(line).toContain("where=webhook")
        expect(line).toContain("reason=changed")
        expect(line).not.toContain("someone.else")
        expect(line).not.toContain(TEST_EMAIL)
        expect((await accessRecord(s.cartId)).attention_reason).toBe(
          "binding_mismatch"
        )
        // Immediately, without the AG6-01 threshold.
        expect((await status(s.orderRef, s.token)).data).toEqual({
          state: "needs_attention",
        })
        expect(unreconciledEvents(s.cartId)).toEqual([
          {
            name: "ac.payment.unreconciled",
            data: { cart_id: s.cartId, payment_session_id: s.ps.id },
          },
        ])
        // A second, different paid event for the same session (and more
        // polls): still exactly one ac.payment.unreconciled for the email
        // subscriber (AG-003-03).
        const again = signedEvent(
          "checkout.session.async_payment_succeeded",
          stripe.mustGet(s.csId)
        )
        expect((await deliver(again.payload, again.header)).status).toBe(200)
        await status(s.orderRef, s.token)
        await new Promise((r) => setTimeout(r, 500))
        expect(unreconciledEvents(s.cartId)).toHaveLength(1)
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        // Stripe shows it paid: no second payment can be started.
        expect((await start(s.cartId)).status).toBe(409)
      })

      it("an address edit that keeps the total, then start again: new bound session, old one expired", async () => {
        const s = await startedCart()
        const moved = { ...NL_ADDRESS, address_1: "Andere Straat 9" }
        const edit = await post(`/store/carts/${s.cartId}`, {
          shipping_address: moved,
          billing_address: moved,
        })
        expect(edit.status).toBe(200)
        const again = await start(s.cartId)
        expect(again.status).toBe(200)
        expect(again.data.checkout_url).not.toBe(stripe.mustGet(s.csId).url)
        expect(stripe.mustGet(s.csId).status).toBe("expired")
        // Since B126-05 the edit itself expired the old session, so start
        // refuses to reuse it as no longer open (before the binding check).
        expect(
          logs.some((l) => l.includes("cart.edit_expired_open_session"))
        ).toBe(true)
        expect(logs.some((l) => l.includes("reason=not_open"))).toBe(true)
        const ps = await currentSession(s.cartId)
        expect((await accessRecord(s.cartId)).bound_session_id).toBe(ps.id)

        await payAndDeliver(ps.data.checkout_session_id)
        await waitFor(
          async () =>
            (await status(s.orderRef, again.data.access_token)).data.state ===
            "paid"
        )
        expect(await ordersForCart(container, s.cartId)).toHaveLength(1)
        expect(unreconciledEvents(s.cartId)).toHaveLength(0)
      })

      it("an edit after the webhook pre-check is caught at cart completion", async () => {
        const s = await startedCart()
        stripe.markPaid(s.csId)
        // The store API refuses an edit once Stripe shows the payment
        // (B114-08), so a late edit can only land through another path, as
        // if it slipped in between the webhook pre-check and Medusa's worker.
        const refused = await post(`/store/carts/${s.cartId}`, {
          email: "late.edit@example.com",
        })
        expect(refused.status).toBe(409)
        expect(refused.data.code).toBe("payment_pending")
        await container
          .resolve(Modules.CART)
          .updateCarts(s.cartId, { email: "late.edit@example.com" })
        await processPaymentWorkflow(container)
          .run({
            input: {
              action: "captured",
              data: { session_id: s.ps.id, amount: withShipping(2590) / 100 },
            } as any,
            throwOnError: false,
          })
          .catch(() => undefined)
        await new Promise((r) => setTimeout(r, 500))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        const line = logs.find(
          (l) =>
            l.includes("payment.binding_mismatch") &&
            l.includes("where=completion")
        )
        expect(line).toBeDefined()
        expect(line).not.toContain("late.edit")
        expect((await status(s.orderRef, s.token)).data).toEqual({
          state: "needs_attention",
        })
        expect(unreconciledEvents(s.cartId)).toHaveLength(1)
      })

      it("an edit that lands while start runs is never bound or handed out (S3-05)", async () => {
        const cartId = await readyCart()
        // Medusa's store cart workflows lock the cart id, not the start
        // route's key: simulate an email edit racing the session creation.
        stripe.beforeNextCreate = async () => {
          await container
            .resolve(Modules.CART)
            .updateCarts(cartId, { email: "racing.edit@example.com" })
        }
        const raced = await start(cartId)
        expect(raced.status).toBe(400)
        expect(raced.data.code).toBe("invalid_cart")
        expect(raced.data.access_token).toBeUndefined()
        expect(logs.some((l) => l.includes("start.cart_changed"))).toBe(true)

        // A fresh start validates the edited cart and binds that.
        const again = await start(cartId)
        expect(again.status).toBe(200)
        const ps = await currentSession(cartId)
        expect((await accessRecord(cartId)).bound_session_id).toBe(ps.id)
        await payAndDeliver(ps.data.checkout_session_id)
        await waitFor(
          async () =>
            (await status(again.data.order_ref, again.data.access_token)).data
              .state === "paid"
        )
      })

      it("an unbound record (legacy session) fails closed", async () => {
        const s = await startedCart()
        const oa = container.resolve(ORDER_ACCESS_MODULE) as any
        const r = await accessRecord(s.cartId)
        await oa.updateOrderAccesses({
          id: r.id,
          binding_hash: null,
          bound_session_id: null,
        })
        const { res } = await payAndDeliver(s.csId)
        expect(res.status).toBe(200)
        await new Promise((r2) => setTimeout(r2, 1500))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
        expect(
          logs.some(
            (l) =>
              l.includes("payment.binding_mismatch") &&
              l.includes("reason=unbound")
          )
        ).toBe(true)
        expect((await status(s.orderRef, s.token)).data.state).toBe(
          "needs_attention"
        )
      })
    })

    describe("session reuse re-checked with Stripe (AG6-04)", () => {
      it("reuse asks Stripe first", async () => {
        const s = await startedCart()
        stripe.calls.length = 0
        const again = await start(s.cartId)
        expect(again.status).toBe(200)
        expect(again.data.checkout_url).toBe(stripe.mustGet(s.csId).url)
        expect(
          stripe.calls.some(
            (c) =>
              c.method === "GET" && c.path === `/v1/checkout/sessions/${s.csId}`
          )
        ).toBe(true)
        expect(
          stripe.calls.filter(
            (c) => c.method === "POST" && c.path === "/v1/checkout/sessions"
          )
        ).toHaveLength(0)
      })

      it.each([
        [
          "expired at Stripe",
          (id: string) => stripe.markExpired(id),
          "not_open",
        ],
        [
          "async payment failed",
          (id: string) => stripe.markAsyncFailed(id),
          "not_open",
        ],
        [
          "metadata no longer matches",
          (id: string) => {
            stripe.mustGet(id).metadata.order_ref = "x".repeat(22)
          },
          "metadata_mismatch",
        ],
      ])(
        "%s: not reused, a new session is created",
        async (_n, change, reason) => {
          const s = await startedCart()
          change(s.csId)
          const again = await start(s.cartId)
          expect(again.status).toBe(200)
          expect(again.data.checkout_url).not.toBe(stripe.mustGet(s.csId).url)
          expect(logs.some((l) => l.includes(`reason=${reason}`))).toBe(true)
          const ps = await currentSession(s.cartId)
          expect(ps.id).not.toBe(s.ps.id)
          expect(stripe.mustGet(ps.data.checkout_session_id).status).toBe(
            "open"
          )
          expect(stripe.mustGet(s.csId).status).not.toBe("open")
          expect((await accessRecord(s.cartId)).bound_session_id).toBe(ps.id)
        }
      )
    })

    describe("delayed webhook and polling (AG6-07)", () => {
      const poll = async (ref: string, token: string, times: number) => {
        const states: string[] = []
        for (let i = 0; i < times; i++) {
          states.push((await status(ref, token)).data.state)
          await new Promise((r) => setTimeout(r, 100))
        }
        return states
      }

      it("pending while open and while the webhook is late; paid only after it; repeats change nothing", async () => {
        const s = await startedCart()
        // Early return: the customer opens the success URL without paying.
        expect(await poll(s.orderRef, s.token, 3)).toEqual([
          "pending",
          "pending",
          "pending",
        ])
        // Paid at Stripe, webhook not delivered yet: still never "paid".
        const session = stripe.markPaid(s.csId)
        expect(await poll(s.orderRef, s.token, 3)).toEqual([
          "pending",
          "pending",
          "pending",
        ])
        expect(await ordersForCart(container, s.cartId)).toHaveLength(0)

        // The delayed webhook arrives; the poller sees paid within its window.
        const ev = signedEvent("checkout.session.completed", session)
        expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        const t0 = Date.now()
        let polls = 0
        await waitFor(
          async () => {
            polls += 1
            return (await status(s.orderRef, s.token)).data.state === "paid"
          },
          { timeoutMs: 20_000, intervalMs: 200 }
        )
        expect(Date.now() - t0).toBeLessThan(60_000)
        expect(polls).toBeGreaterThanOrEqual(1)

        // Repeated and second-type deliveries: acknowledged, one order.
        const dup = await deliver(ev.payload, ev.header)
        expect(dup.data.duplicate).toBe(true)
        const asyncOk = signedEvent(
          "checkout.session.async_payment_succeeded",
          session
        )
        expect((await deliver(asyncOk.payload, asyncOk.header)).status).toBe(
          200
        )
        await new Promise((r) => setTimeout(r, 1500))
        expect(await ordersForCart(container, s.cartId)).toHaveLength(1)
        expect(await poll(s.orderRef, s.token, 3)).toEqual([
          "paid",
          "paid",
          "paid",
        ])
        expect(unreconciledEvents(s.cartId)).toHaveLength(0)
      })

      it("a late paid-looking event never turns a failed or expired session paid", async () => {
        const a = await startedCart()
        stripe.markAsyncFailed(a.csId)
        const b = await startedCart()
        stripe.markExpired(b.csId)
        // Signed events that claim "paid" while Stripe says otherwise:
        // authorization re-reads Stripe, so no capture and no order.
        for (const x of [a, b]) {
          const fake = {
            ...stripe.mustGet(x.csId),
            status: "complete" as const,
            payment_status: "paid" as const,
          }
          const ev = signedEvent("checkout.session.completed", fake)
          expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        }
        await new Promise((r) => setTimeout(r, 2500))
        expect(await ordersForCart(container, a.cartId)).toHaveLength(0)
        expect(await ordersForCart(container, b.cartId)).toHaveLength(0)
        expect((await status(a.orderRef, a.token)).data.state).toBe("failed")
        expect((await status(b.orderRef, b.token)).data.state).toBe("expired")
      })
    })

    describe("guest order access", () => {
      it("status route: unknown ref, missing and wrong token are the same 404", async () => {
        const s = await startedCart()
        const responses = [
          await status(s.orderRef),
          await status(s.orderRef, "x".repeat(43)),
          await status("AAAAAAAAAAAAAAAAAAAAAA", s.token),
          await status("not-a-ref", s.token),
        ]
        for (const r of responses) {
          expect(r.status).toBe(404)
          expect(r.data).toEqual(responses[0].data)
        }
        expect((await status(s.orderRef, s.token)).data).toEqual({
          state: "pending",
        })
        const noKey = await api.get(`/store/ac/orders/${s.orderRef}/status`, {
          ...ok,
          headers: { "x-ac-order-token": s.token },
        })
        expect(noKey.status).toBeGreaterThanOrEqual(400)
      })

      it("blocks guest GET /store/orders/:id and hides completed carts", async () => {
        const s = await paidOrder()
        const [link] = await ordersForCart(container, s.cartId)
        const order = await get(`/store/orders/${link.order_id}`)
        expect(order.status).toBe(401)
        expect(JSON.stringify(order.data)).not.toContain(TEST_EMAIL)
        const cart = await get(`/store/carts/${s.cartId}`)
        expect(cart.status).toBe(404)
        const upd = await post(`/store/carts/${s.cartId}`, {
          email: "x@example.com",
        })
        expect(upd.status).toBe(404)
        const items = await post(`/store/carts/${s.cartId}/line-items`, {
          variant_id: await variantId("DEMO-MUG-STD"),
          quantity: 1,
        })
        expect(items.status).toBe(404)
      })

      // Keep these two tests last: the status IP limiter is shared (Redis)
      // and per IP, so later failed lookups in the same window would get 429.
      it("limits only failed lookups per IP; a valid token is never throttled (B-01)", async () => {
        const s = await startedCart()
        const limit = 30
        const results: number[] = []
        for (let i = 0; i <= limit; i++) {
          results.push((await status(s.orderRef, "x".repeat(43))).status)
        }
        // Earlier tests may already have used part of this minute's budget.
        const first429 = results.indexOf(429)
        expect(first429).toBeGreaterThan(0)
        expect(results.slice(0, first429).every((c) => c === 404)).toBe(true)
        expect(results.slice(first429).every((c) => c === 429)).toBe(true)
        for (let i = 0; i < limit + 5; i++) {
          const ok = await status(s.orderRef, s.token)
          expect(ok.status).toBe(200)
        }
      })

      it("limits failed lookups per order_ref too, with Retry-After (R-024)", async () => {
        const s = await startedCart()
        const codes: number[] = []
        for (let i = 0; i < 11; i++) {
          codes.push((await status(s.orderRef, "y".repeat(43))).status)
        }
        // STATUS_REF_RATE_LIMIT default 10; the per-IP budget (30) may also
        // be partly used by earlier tests, so 429 can come earlier, never later.
        expect(codes[10]).toBe(429)
        const first = codes.indexOf(429)
        expect(codes.slice(first).every((c) => c === 429)).toBe(true)
        const over = await status(s.orderRef, "y".repeat(43))
        expect(Number(over.headers["retry-after"])).toBeGreaterThanOrEqual(1)
        expect(JSON.stringify(over.data)).not.toContain(s.orderRef)
        // The real token still works.
        expect((await status(s.orderRef, s.token)).status).toBe(200)
      })
    })
  },
})
