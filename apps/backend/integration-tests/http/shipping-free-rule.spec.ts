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
const DE_RATE = SHIPPING_RATES.de.amount_minor / 100
const DE_ADDRESS = {
  first_name: "Testa",
  last_name: "Kunde",
  address_1: "Teststraße 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}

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

    async function setPrice(amount: number) {
      await updateProductVariantsWorkflow(container).run({
        input: {
          selector: { id: variantId },
          update: { prices: [{ currency_code: "eur", amount }] },
        },
      })
    }

    /** A guest cart with `quantity` mugs (NL unless `de`). */
    async function cartWith(quantity: number, market: "nl" | "de" = "nl") {
      const address = market === "de" ? DE_ADDRESS : NL_ADDRESS
      const created = await post("/store/carts", {
        region_id: seed.region_ids[market],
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
        shipping_address: address,
        billing_address: address,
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
          id: string
          item_total: number
          shipping_total: number
          shipping_tax_total: number
          items: { id: string }[]
        },
      }
    }

    const readCart = async (id: string) =>
      (await get(`/store/carts/${id}`)).data.cart as {
        item_total: number
        shipping_total: number
        shipping_tax_total: number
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
      const { cart } = await shipping(await cartWith(2))
      expect(cart.item_total).toBe(60)
      expect(cart.shipping_total).toBe(0)
      const id = cart.id
      const less = await post(
        `/store/carts/${id}/line-items/${cart.items[0].id}`,
        { quantity: 1 }
      )
      expect([less.status, less.data?.message]).toEqual([200, undefined])
      const after = await readCart(id)
      expect(after.item_total).toBe(30)
      expect(after.shipping_total).toBe(NL_RATE)
    })

    it("NL rate carries 21 % VAT inside the 4.95 (tax-inclusive region)", async () => {
      await setPrice(49.99)
      const { cart } = await shipping(await cartWith(1))
      expect(cart.shipping_total).toBe(NL_RATE)
      // 4.95 - 4.95 / 1.21 = 0.859 -> 0.86
      expect(cart.shipping_tax_total).toBeCloseTo(0.86, 2)
    })

    it("DE charges 5.95 (19 % VAT inside) at EUR 49.99 and ships free at EUR 50.00", async () => {
      await setPrice(49.99)
      const below = await shipping(await cartWith(1, "de"))
      expect(below.cart.item_total).toBe(49.99)
      expect(below.listed).toBe(DE_RATE)
      expect(below.cart.shipping_total).toBe(DE_RATE)
      // 5.95 / 1.19 = 5.00 exactly, so 0.95 VAT
      expect(below.cart.shipping_tax_total).toBeCloseTo(0.95, 2)

      await setPrice(50)
      const at = await shipping(await cartWith(1, "de"))
      expect(at.cart.item_total).toBe(50)
      expect(at.listed).toBe(0)
      expect(at.cart.shipping_total).toBe(0)
      expect(at.cart.shipping_tax_total).toBe(0)
    })

    it("stays free when removing an item leaves exactly EUR 50.00, charges below it", async () => {
      await setPrice(25)
      const { cart } = await shipping(await cartWith(3))
      expect(cart.item_total).toBe(75)
      expect(cart.shipping_total).toBe(0)
      const line = `/store/carts/${cart.id}/line-items/${cart.items[0].id}`
      expect((await post(line, { quantity: 2 })).status).toBe(200)
      const at = await readCart(cart.id)
      expect(at.item_total).toBe(50)
      expect(at.shipping_total).toBe(0)
      expect((await post(line, { quantity: 1 })).status).toBe(200)
      const below = await readCart(cart.id)
      expect(below.item_total).toBe(25)
      expect(below.shipping_total).toBe(NL_RATE)
    })
  },
})
