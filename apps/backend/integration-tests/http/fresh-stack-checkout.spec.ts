import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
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
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { DEMO_PRODUCTS } from "../../src/scripts/demo-catalogue"

/**
 * B185-10 (G10 in reports-0915/B181-07.md): on a freshly seeded stack (demo
 * seed with both stores, nothing else) the first checkout of the demo cap in
 * the first store must start and be paid, like the rehearsal's smoke
 * checkout. G10 was the demo-mug: the first store (the demo channel, not a
 * store profile) sold it at its base price 12.95 while the second store's
 * price was 14.25, so the price floor (no channel sells below any store,
 * owner rule P7) refused it with 409 below_store_price, reason
 * undercuts_store, on every run. The seed data broke the rule, not a race.
 */

const DE_ADDRESS = {
  ...NL_ADDRESS,
  address_1: "Teststrasse 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}
/** A store sells in its own market only (B133-01), so its carts use it. */
const ADDRESS = { nl: NL_ADDRESS, de: DE_ADDRESS }
type Market = keyof typeof ADDRESS

applyTestEnv()
jest.setTimeout(180 * 1000)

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

    const request = (key: string) => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": key },
    })
    const get = (key: string, path: string) => api.get(path, request(key))
    const post = (key: string, path: string, body: unknown = {}) =>
      api.post(path, body, request(key))

    async function variantOf(key: string, handle: string) {
      const res = await get(
        key,
        `/store/products?handle=${handle}&region_id=${seed.region_ids.nl}&fields=id,*variants`
      )
      expect(res.status).toBe(200)
      expect(res.data.products).toHaveLength(1)
      return res.data.products[0].variants[0].id as string
    }

    async function readyCart(
      key: string,
      variant_id: string,
      market: Market = "nl"
    ) {
      const created = await post(key, "/store/carts", {
        region_id: seed.region_ids[market],
      })
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      const add = await post(key, `/store/carts/${id}/line-items`, {
        variant_id,
        quantity: 1,
      })
      expect(add.status).toBe(200)
      const upd = await post(key, `/store/carts/${id}`, {
        email: TEST_EMAIL,
        shipping_address: ADDRESS[market],
        billing_address: ADDRESS[market],
      })
      expect(upd.status).toBe(200)
      const opts = await get(key, `/store/shipping-options?cart_id=${id}`)
      expect(opts.status).toBe(200)
      const sm = await post(key, `/store/carts/${id}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      expect(sm.status).toBe(200)
      return sm.data.cart as { id: string; total: number }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, { secondStore: true })
    })

    it("the first demo-cap checkout in the first store starts and is paid (smoke path)", async () => {
      const key = seed.publishable_key
      const cart = await readyCart(key, await variantOf(key, "demo-cap"))
      const started = await post(key, `/store/ac/checkout/${cart.id}/start`)
      expect({ status: started.status, body: started.data }).toMatchObject({
        status: 200,
      })
      const session = [...stripe.sessions.values()].find(
        (s) => s.url === started.data.checkout_url
      )
      expect(session!.amount_total).toBe(Math.round(cart.total * 100))
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        stripe.markPaid(session!.id)
      )
      const res = await api.post(WEBHOOK_PATH, payload, {
        validateStatus: () => true,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
      expect(res.status).toBe(200)
      await waitFor(
        async () => (await ordersForCart(container, cart.id)).length > 0
      )
    })
    it("every product of both demo stores starts checkout in its own store (no below_store_price)", async () => {
      const refused: unknown[] = []
      // The demo channel sells in nl here; the second store's market is de.
      const stores: [string, Market][] = [
        [seed.publishable_key, "nl"],
        [seed.store2!.publishable_key, "de"],
      ]
      for (const [key, market] of stores) {
        // Every variant each store's key offers (published products only).
        const res = await get(
          key,
          `/store/products?limit=50&region_id=${seed.region_ids[market]}&fields=handle,*variants`
        )
        expect(res.status).toBe(200)
        expect(res.data.products.length).toBeGreaterThanOrEqual(5)
        for (const product of res.data.products) {
          const handle = product.handle as string
          // A variant in stock (some demo variants are seeded sold out).
          const inStock = new Set(
            DEMO_PRODUCTS.flatMap((p) => p.variants)
              .filter((v) => v.stock > 0)
              .map((v) => v.sku)
          )
          const variant = product.variants.find((v: any) => inStock.has(v.sku))
          const cart = await readyCart(key, variant.id, market)
          const started = await post(key, `/store/ac/checkout/${cart.id}/start`)
          if (started.status !== 200)
            refused.push({ handle, status: started.status, body: started.data })
        }
      }
      expect(refused).toEqual([])
    })
  },
})
