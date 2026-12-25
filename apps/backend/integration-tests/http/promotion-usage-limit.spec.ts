import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  createPromotionsWorkflow,
  createSalesChannelsWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"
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
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { overrunCount } from "../../src/lib/checkout/promotion-overrun"

/**
 * B126-02 (decision F1) + B158-05: promotion usage limits. Checkout start
 * refuses a promotion with no use left before payment, counting uses held by
 * other live checkouts, so two carts racing for the last use cannot both
 * start. If a paid cart still runs over the limit (here: the limit is lowered
 * after both checkouts started), both orders are created at the paid price
 * (no refund) and the overrun is recorded for the promotion_overrun ops
 * alert. Real Postgres
 * and Redis; Stripe is the local FIXTURE server. Promotions are blocked on
 * store carts (AG-007-20b), so a channel outside the stores is used.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const SKU = "DEMO-MUG-STD"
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
    let variantId: string
    let key: string

    const request = {
      validateStatus: () => true,
      headers: { "x-publishable-api-key": "" },
    }
    const get = (path: string) => api.get(path, request)
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, request)
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        validateStatus: () => true,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })

    async function promotion(code: string, limit: number) {
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code,
              type: "standard",
              status: "active",
              limit,
              application_method: {
                type: "percentage",
                target_type: "order",
                allocation: "across",
                value: 10,
                currency_code: "eur",
              },
            } as never,
          ],
        },
      })
    }

    /** Waits for the counters (usage registers next to the order link). */
    async function settled(
      code: string,
      want: { limit: number; used: number }
    ) {
      await waitFor(
        async () => {
          const c = await counters(code)
          return c.limit === want.limit && c.used === want.used
        },
        { timeoutMs: 30000 }
      ).catch(() => undefined)
      return counters(code)
    }

    async function counters(code: string) {
      const [p] = await container
        .resolve(Modules.PROMOTION)
        .listPromotions({ code: [code] })
      return { limit: p.limit, used: p.used }
    }

    /** A guest cart with address, shipping and the promotion applied. */
    async function promoCart(code: string) {
      const created = await post("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      expect(
        (
          await post(`/store/carts/${id}/line-items`, {
            variant_id: variantId,
            quantity: 1,
          })
        ).status
      ).toBe(200)
      expect(
        (
          await post(`/store/carts/${id}`, {
            email: TEST_EMAIL,
            shipping_address: NL_ADDRESS,
            billing_address: NL_ADDRESS,
          })
        ).status
      ).toBe(200)
      const opts = await get(`/store/shipping-options?cart_id=${id}`)
      expect(opts.status).toBe(200)
      expect(
        (
          await post(`/store/carts/${id}/shipping-methods`, {
            option_id: opts.data.shipping_options[0].id,
          })
        ).status
      ).toBe(200)
      const applied = await post(`/store/carts/${id}/promotions`, {
        promo_codes: [code],
      })
      expect(applied.status).toBe(200)
      expect(Number(applied.data.cart.discount_total)).toBeGreaterThan(0)
      return id
    }

    const start = (cartId: string) => post(`/store/ac/checkout/${cartId}/start`)

    function sessionFor(url: string) {
      const s = [...stripe.sessions.values()].find((x) => x.url === url)
      expect(s).toBeDefined()
      return s!
    }

    async function pay(url: string) {
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        stripe.markPaid(sessionFor(url).id)
      )
      return deliver(payload, header)
    }

    async function orderTotal(cartId: string) {
      const [link] = await ordersForCart(container, cartId)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "order",
        fields: ["id", "total", "discount_total"],
        filters: { id: link.order_id },
      })
      return data[0]
    }

    const cents = (n: number) => Math.round(Number(n) * 100)
    const knex = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "product_id"],
        filters: { sku: SKU },
      })
      variantId = data[0].id
      const { result: channels } = await createSalesChannelsWorkflow(
        container
      ).run({ input: { salesChannelsData: [{ name: "Promo side channel" }] } })
      const channel = channels[0].id
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: { id: seed.stock_location_id, add: [channel] },
      })
      const { result: keys } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [{ title: "promo", type: "publishable", created_by: "" }],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: keys[0].id, add: [channel] },
      })
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: channel, add: [data[0].product_id as string] },
      })
      key = keys[0].token
      request.headers["x-publishable-api-key"] = key
    })

    beforeEach(() => {
      stripe.reset()
    })

    it("refuses checkout start before payment once the promotion's last use is taken", async () => {
      await promotion("LASTONE", 1)
      const a = await promoCart("LASTONE")
      const b = await promoCart("LASTONE")

      const startedA = await start(a)
      expect(startedA.status).toBe(200)
      expect((await pay(startedA.data.checkout_url)).status).toBe(200)
      await waitFor(
        async () => (await ordersForCart(container, a)).length > 0,
        {
          timeoutMs: 40000,
        }
      )
      expect(await settled("LASTONE", { limit: 1, used: 1 })).toEqual({
        limit: 1,
        used: 1,
      })

      const sessionsBefore = stripe.sessions.size
      const refused = await start(b)
      expect(refused.status).toBe(409)
      expect(refused.data.code).toBe("promotion_limit_reached")
      // No payment page was made for the refused cart.
      expect(stripe.sessions.size).toBe(sessionsBefore)
      expect(await counters("LASTONE")).toEqual({ limit: 1, used: 1 })
    })

    it("lets only one of two carts racing for the last use start checkout (B158-05)", async () => {
      await promotion("RACE0", 1)
      const c = await promoCart("RACE0")
      const d = await promoCart("RACE0")

      // The live checkout of the winner holds the last use, so the other
      // cart is refused before payment.
      const res = await Promise.all([start(c), start(d)])
      expect(res.map((r) => r.status).sort()).toEqual([200, 409])
      const refused = res.find((r) => r.status !== 200)!
      expect(refused.data.code).toBe("promotion_limit_reached")
      expect(await counters("RACE0")).toEqual({ limit: 1, used: 0 })
    })

    it("honours both paid orders when the limit is lowered after both started, and records the overrun", async () => {
      await promotion("RACE1", 2)
      const before = await overrunCount(knex(), 0)
      const c = await promoCart("RACE1")
      const d = await promoCart("RACE1")

      // Both start while two uses are left: both pass the pre-payment check.
      const [sc, sd] = await Promise.all([start(c), start(d)])
      expect([sc.status, sd.status]).toEqual([200, 200])

      // The limit is lowered under the two live checkouts (an admin edit),
      // so the second paid completion runs over it.
      const promotionModule = container.resolve(Modules.PROMOTION)
      const [p] = await promotionModule.listPromotions({ code: ["RACE1"] })
      await promotionModule.updatePromotions([{ id: p.id, limit: 1 }] as never)
      expect(await counters("RACE1")).toEqual({ limit: 1, used: 0 })
      const paid = {
        [c]: sessionFor(sc.data.checkout_url).amount_total,
        [d]: sessionFor(sd.data.checkout_url).amount_total,
      }

      // Both customers pay at the same moment.
      const delivered = await Promise.all([
        pay(sc.data.checkout_url),
        pay(sd.data.checkout_url),
      ])
      expect(delivered.map((r) => r.status)).toEqual([200, 200])
      for (const cart of [c, d]) {
        await waitFor(
          async () => (await ordersForCart(container, cart)).length > 0,
          { timeoutMs: 60000 }
        )
        // Honoured at the paid price: the discount stays, no refund.
        const order = await orderTotal(cart)
        expect(cents(order.total)).toBe(paid[cart])
        expect(Number(order.discount_total)).toBeGreaterThan(0)
      }
      // Completion ran through for both (a refused usage would roll the cart
      // back and log payment.refund_required for a paid customer). The order
      // row exists before completeCartWorkflow's later step stamps
      // completed_at, so wait for the stamp (CI race, B171-13) instead of
      // reading it right after the order appeared; the assertion is unchanged.
      const readCarts = async () =>
        (
          await container.resolve(ContainerRegistrationKeys.QUERY).graph({
            entity: "cart",
            fields: ["id", "completed_at", "payment_collection.status"],
            filters: { id: [c, d] },
          })
        ).data
      await waitFor(
        async () => (await readCarts()).every((x: any) => !!x.completed_at),
        { timeoutMs: 30000 }
      ).catch(() => undefined)
      const carts = await readCarts()
      expect(carts.map((x: any) => !!x.completed_at)).toEqual([true, true])
      for (const x of carts) {
        expect(["authorized", "completed"]).toContain(
          x.payment_collection?.status
        )
      }

      // The limit was raised by exactly the overrun and the use counted.
      expect(await settled("RACE1", { limit: 2, used: 2 })).toEqual({
        limit: 2,
        used: 2,
      })
      expect(await overrunCount(knex(), 0)).toBe(before + 1)

      // The pre-payment check still holds the raised limit.
      const e = await promoCart("RACE1").catch(() => null)
      if (e) {
        const refused = await start(e)
        expect(refused.status).toBe(409)
        expect(refused.data.code).toBe("promotion_limit_reached")
      }
    })
  },
})
