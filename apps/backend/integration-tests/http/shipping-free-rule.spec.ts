import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createPromotionsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, NL_ADDRESS, TEST_EMAIL } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { SHIPPING_RATES } from "../../src/lib/markets/shipping"

/**
 * D-045 free-shipping rule against real Medusa pricing (review IR-W2-77 M2):
 * the seeded option charges the market rate below EUR 50.00 of `item_total`
 * (after discounts, VAT included) and 0 from it. Real Postgres and Redis;
 * the demo seed's own option and price rows (`shippingOptionPrices`). The
 * demo channel has no store profile, so a promotion is allowed on its carts
 * (store carts refuse promotions, AG-007-20b).
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

const SKU = "DEMO-MUG-STD"
const NL_RATE = SHIPPING_RATES.nl.amount_minor / 100

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let variantId: string

    const request = () => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const get = (path: string) => api.get(path, request())
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, request())
    const del = (path: string) => api.delete(path, request())

    async function setPrice(amount: number) {
      await updateProductVariantsWorkflow(container).run({
        input: {
          selector: { id: variantId },
          update: { prices: [{ currency_code: "eur", amount }] },
        },
      })
    }

    /** A guest NL cart with `quantity` mugs and the cheapest option set. */
    async function cartWith(quantity: number) {
      const created = await post("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      const add = await post(`/store/carts/${id}/line-items`, {
        variant_id: variantId,
        quantity,
      })
      expect(add.status).toBe(200)
      const upd = await post(`/store/carts/${id}`, {
        email: TEST_EMAIL,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      expect(upd.status).toBe(200)
      return id
    }

    async function shipping(id: string) {
      const opts = await get(`/store/shipping-options?cart_id=${id}`)
      expect(opts.status).toBe(200)
      expect(opts.data.shipping_options).toHaveLength(1)
      const sm = await post(`/store/carts/${id}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      expect(sm.status).toBe(200)
      return {
        listed: opts.data.shipping_options[0].amount as number,
        cart: sm.data.cart as {
          item_total: number
          shipping_total: number
          items: { id: string }[]
        },
      }
    }

    const readCart = async (id: string) =>
      (await get(`/store/carts/${id}`)).data.cart as {
        item_total: number
        shipping_total: number
        items: { id: string }[]
      }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: SKU },
      })
      variantId = data[0].id
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code: "TENEUR",
              type: "standard",
              status: "active",
              is_tax_inclusive: true,
              application_method: {
                type: "fixed",
                target_type: "order",
                allocation: "across",
                value: 10,
                currency_code: "eur",
              },
            } as never,
          ],
        },
      })
    })

    it("charges the rate at EUR 49.99 of items", async () => {
      await setPrice(49.99)
      const { listed, cart } = await shipping(await cartWith(1))
      expect(cart.item_total).toBe(49.99)
      expect(listed).toBe(NL_RATE)
      expect(cart.shipping_total).toBe(NL_RATE)
    })

    it("ships free at exactly EUR 50.00 of items", async () => {
      await setPrice(50)
      const { listed, cart } = await shipping(await cartWith(1))
      expect(cart.item_total).toBe(50)
      expect(listed).toBe(0)
      expect(cart.shipping_total).toBe(0)
    })

    it("ships free at EUR 60.00 less a EUR 10.00 discount (50.00 after discounts)", async () => {
      await setPrice(30)
      const id = await cartWith(2)
      const applied = await post(`/store/carts/${id}/promotions`, {
        promo_codes: ["TENEUR"],
      })
      expect(applied.status).toBe(200)
      const { listed, cart } = await shipping(id)
      expect(cart.item_total).toBe(50)
      expect(listed).toBe(0)
      expect(cart.shipping_total).toBe(0)
    })

    it("charges the rate again when an item is removed after the free method was set", async () => {
      await setPrice(30)
      const id = await cartWith(1)
      const second = await post(`/store/carts/${id}/line-items`, {
        variant_id: variantId,
        quantity: 1,
        metadata: { split: "second line" },
      })
      expect(second.status).toBe(200)
      const { cart } = await shipping(id)
      expect(cart.item_total).toBe(60)
      expect(cart.shipping_total).toBe(0)
      const removed = await del(
        `/store/carts/${id}/line-items/${cart.items[1].id}`
      )
      expect(removed.status).toBe(200)
      const after = await readCart(id)
      expect(after.item_total).toBe(30)
      expect(after.shipping_total).toBe(NL_RATE)
    })
  },
})
