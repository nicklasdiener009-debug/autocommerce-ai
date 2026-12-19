import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  flattenObjectToKeyValuePairs,
  generateJwtToken,
  isPresent,
  Modules,
  PriceListStatus,
  PriceListType,
  ProductStatus,
  QueryContext,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  createPriceListsWorkflow,
  createProductsWorkflow,
  createSalesChannelsWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, NL_ADDRESS, TEST_EMAIL, TEST_ENV } from "../helpers"
import {
  seedDemo,
  SHIPPING_PROFILE_NAME,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { GPSR_SAFETY } from "../fixtures/gpsr"

/**
 * Store prices on product pages and carts (PROMPT-007 AG-007-01,
 * product-lifecycle.md section 7.2). Cases are numbered as in
 * docs/org/reports/PROMPT-007/multi-store-pricing-spike.md section 3.1. Not
 * here: 4 (second process), 5 and the second half of 6 (checkout start), and
 * the publication half of 8 (wave 4 of the implementation plan).
 *
 * Needs the store-pricing entries in src/api/middlewares.ts.
 *
 * The runner restores the database before each test to its state after
 * beforeAll, which holds no price list: a test that needs store prices calls
 * `setStorePrices` itself.
 */

applyTestEnv()
jest.setTimeout(120 * 1000)

const BASE = 20
const STORE_A = 25
const STORE_B = 30
const HANDLE = "multi-store-product"
const DE_ADDRESS = {
  ...NL_ADDRESS,
  address_1: "Teststrasse 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}

type Country = "nl" | "de"
type Store = { channel: string; key: string }

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let a: Store
    let b: Store
    /** Sells the product but never gets a price of its own. */
    let c: Store
    let productId: string
    let variantId: string

    const request = (key: string) => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": key },
    })
    const get = (key: string, path: string) => api.get(path, request(key))
    const post = (key: string, path: string, body: unknown) =>
      api.post(path, body, request(key))

    async function createKey(title: string, channels: string[]) {
      const { result } = await createApiKeysWorkflow(container).run({
        input: { api_keys: [{ title, type: "publishable", created_by: "" }] },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: channels },
      })
      return result[0].token
    }

    async function createStore(name: string): Promise<Store> {
      const { result } = await createSalesChannelsWorkflow(container).run({
        input: { salesChannelsData: [{ name }] },
      })
      const channel = result[0].id
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: { id: seed.stock_location_id, add: [channel] },
      })
      return { channel, key: await createKey(name, [channel]) }
    }

    async function setStorePrices() {
      await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            { store: a, amount: STORE_A },
            { store: b, amount: STORE_B },
          ].map(({ store, amount }) => ({
            title: `Store price ${amount}`,
            description: "Test store price",
            type: PriceListType.OVERRIDE,
            status: PriceListStatus.ACTIVE,
            rules: { sales_channel_id: [store.channel] },
            prices: [{ variant_id: variantId, currency_code: "eur", amount }],
          })),
        },
      })
    }

    const market = (country: Country) =>
      `region_id=${seed.region_ids[country]}&country_code=${country}`

    /** The calculated price on every route that shows one. */
    async function pagePrices(key: string, country: Country = "nl") {
      const q = market(country)
      const variantQ = `${q}&fields=*calculated_price`
      const [list, detail, variants, variant] = await Promise.all([
        get(key, `/store/products?handle=${HANDLE}&${q}`),
        get(key, `/store/products/${productId}?${q}`),
        get(key, `/store/product-variants?id=${variantId}&${variantQ}`),
        get(key, `/store/product-variants/${variantId}?${variantQ}`),
      ])
      expect(
        [list, detail, variants, variant].map((res) => res.status)
      ).toEqual([200, 200, 200, 200])
      return {
        list: list.data.products[0].variants[0].calculated_price,
        detail: detail.data.product.variants[0].calculated_price,
        variants: variants.data.variants[0].calculated_price,
        variant: variant.data.variant.calculated_price,
      }
    }

    async function expectPagePrice(
      key: string,
      amount: number,
      country: Country = "nl"
    ) {
      for (const [route, price] of Object.entries(
        await pagePrices(key, country)
      )) {
        expect({
          route,
          amount: price.calculated_amount,
          with_tax: Number(price.calculated_amount_with_tax.toFixed(2)),
          tax_inclusive: price.is_calculated_price_tax_inclusive,
        }).toEqual({
          route,
          amount,
          with_tax: amount,
          tax_inclusive: true,
        })
      }
    }

    async function createCart(key: string, body: object = {}) {
      const res = await post(key, "/store/carts", {
        region_id: seed.region_ids.nl,
        ...body,
      })
      expect(res.status).toBe(200)
      return res.data.cart
    }

    async function addItem(key: string, cartId: string) {
      const res = await post(key, `/store/carts/${cartId}/line-items`, {
        variant_id: variantId,
        quantity: 1,
      })
      expect(res.status).toBe(200)
      return res.data.cart
    }

    async function updateCart(key: string, cartId: string, body: object) {
      const res = await post(key, `/store/carts/${cartId}`, body)
      expect(res.status).toBe(200)
      return res.data.cart
    }

    const linePrices = (cart: any) =>
      cart.items.map((item: any) => ({
        unit_price: item.unit_price,
        is_tax_inclusive: item.is_tax_inclusive,
      }))
    const line = (unit_price: number) => [
      { unit_price, is_tax_inclusive: true },
    ]

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      a = { channel: seed.sales_channel_id, key: seed.publishable_key }
      b = await createStore("Store B (test)")
      c = await createStore("Store C (test)")
      const [profile] = await container
        .resolve(Modules.FULFILLMENT)
        .listShippingProfiles({ name: SHIPPING_PROFILE_NAME })
      const { result } = await createProductsWorkflow(container).run({
        input: {
          products: [
            {
              title: "Multi-store product",
                metadata: { ac_safety: GPSR_SAFETY },
              handle: HANDLE,
              status: ProductStatus.PUBLISHED,
              shipping_profile_id: profile.id,
              sales_channels: [a, b, c].map(({ channel }) => ({ id: channel })),
              options: [{ title: "Type", values: ["Standard"] }],
              variants: [
                {
                  title: "Standard",
                  sku: "TEST-MULTI-STORE",
                  manage_inventory: false,
                  options: { Type: "Standard" },
                  prices: [{ currency_code: "eur", amount: BASE }],
                },
              ],
            },
          ],
        },
      })
      productId = result[0].id
      variantId = result[0].variants[0].id
    })

    it("no store price list: prices are exactly Medusa's own", async () => {
      const lists = await container
        .resolve(Modules.PRICING)
        .listPriceLists({}, { select: ["id"] })
      expect(lists).toHaveLength(0)

      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      for (const country of ["nl", "de"] as const) {
        const res = await get(
          a.key,
          `/store/products?limit=50&${market(country)}`
        )
        expect(res.status).toBe(200)
        const variants = res.data.products.flatMap((p: any) => p.variants)
        // The context Medusa builds itself: no sales channel.
        const { data } = await query.graph({
          entity: "product_variant",
          fields: ["id", "calculated_price.*"],
          filters: { id: variants.map((v: any) => v.id) },
          context: {
            calculated_price: QueryContext({
              region_id: seed.region_ids[country],
              currency_code: "eur",
            }),
          },
        })
        expect(data.length).toBeGreaterThan(1)
        expect(data).toHaveLength(variants.length)
        for (const own of JSON.parse(JSON.stringify(data))) {
          const shown = variants.find((v: any) => v.id === own.id)
          expect(shown.calculated_price).toMatchObject(own.calculated_price)
        }
      }

      for (const store of [a, b]) {
        await expectPagePrice(store.key, BASE)
        const withItems = await createCart(store.key, {
          items: [{ variant_id: variantId, quantity: 1 }],
        })
        expect(linePrices(withItems)).toEqual(line(BASE))
        const empty = await createCart(store.key)
        expect(linePrices(await addItem(store.key, empty.id))).toEqual(
          line(BASE)
        )
      }
    })

    it("case 1: every product route shows the store's price, VAT included", async () => {
      await setStorePrices()
      for (const country of ["nl", "de"] as const) {
        await expectPagePrice(a.key, STORE_A, country)
        await expectPagePrice(b.key, STORE_B, country)
      }
    })

    it("a key with two stores gets the base price, not a guess", async () => {
      await setStorePrices()
      const key = await createKey("Two stores (test)", [a.channel, b.channel])
      await expectPagePrice(key, BASE)
      // Medusa itself refuses to pick a store for the cart.
      const cart = await post(key, "/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(cart.status).toBe(400)
    })

    it("case 2: adding, changing and creating with items give the page price", async () => {
      await setStorePrices()
      for (const [store, amount] of [
        [a, STORE_A],
        [b, STORE_B],
      ] as const) {
        const empty = await createCart(store.key)
        const added = await addItem(store.key, empty.id)
        expect(linePrices(added)).toEqual(line(amount))
        const changed = await post(
          store.key,
          `/store/carts/${added.id}/line-items/${added.items[0].id}`,
          { quantity: 3 }
        )
        expect(changed.status).toBe(200)
        expect(changed.data.cart.items[0].quantity).toBe(3)
        expect(linePrices(changed.data.cart)).toEqual(line(amount))

        const withItems = await createCart(store.key, {
          items: [{ variant_id: variantId, quantity: 2 }],
        })
        expect(linePrices(withItems)).toEqual(line(amount))
      }
    })

    it("case 3: the price survives a full cart and a region change", async () => {
      await setStorePrices()
      const calculate = jest.spyOn(
        container.resolve(Modules.PRICING),
        "calculatePrices"
      )
      try {
        for (const [store, amount] of [
          [a, STORE_A],
          [b, STORE_B],
        ] as const) {
          const { id } = await createCart(store.key)
          await addItem(store.key, id)
          const full = await updateCart(store.key, id, {
            email: TEST_EMAIL,
            shipping_address: NL_ADDRESS,
            billing_address: NL_ADDRESS,
          })
          expect(linePrices(full)).toEqual(line(amount))

          const options = await get(
            store.key,
            `/store/shipping-options?cart_id=${id}`
          )
          expect(options.status).toBe(200)
          const shipped = await post(
            store.key,
            `/store/carts/${id}/shipping-methods`,
            { option_id: options.data.shipping_options[0].id }
          )
          expect(shipped.status).toBe(200)

          calculate.mockClear()
          const repriced = await post(
            store.key,
            `/store/carts/${id}/line-items/${full.items[0].id}`,
            { quantity: 2 }
          )
          expect(repriced.status).toBe(200)
          expect(linePrices(repriced.data.cart)).toEqual(line(amount))
          // Above 10 values Medusa drops the attributes it does not know, so
          // the case proves nothing unless the context is really that large.
          const sizes = calculate.mock.calls.map(([, options]) => {
            const { quantity, currency_code, ...context } =
              options?.context ?? {}
            void quantity
            void currency_code
            return Object.values(flattenObjectToKeyValuePairs(context)).filter(
              (v) => isPresent(v)
            ).length
          })
          expect(Math.max(...sizes)).toBeGreaterThan(10)

          // Medusa clears the address on a region change, so send it again.
          const moved = await updateCart(store.key, id, {
            region_id: seed.region_ids.de,
          })
          expect(linePrices(moved)).toEqual(line(amount))
          const german = await updateCart(store.key, id, {
            shipping_address: DE_ADDRESS,
            billing_address: DE_ADDRESS,
          })
          expect(linePrices(german)).toEqual(line(amount))
        }
      } finally {
        calculate.mockRestore()
      }
    })

    it("case 6, first half: a cart cannot be moved to another store", async () => {
      await setStorePrices()
      const { id } = await createCart(a.key)
      await addItem(a.key, id)
      for (const [key, sales_channel_id] of [
        [a.key, b.channel],
        [b.key, b.channel],
        [a.key, null],
        [a.key, a.channel],
      ] as const) {
        const res = await post(key, `/store/carts/${id}`, { sales_channel_id })
        expect(res.status).toBe(400)
        expect(res.data.code).toBe("sales_channel_not_allowed")
      }
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "cart",
        fields: ["sales_channel_id"],
        filters: { id },
      })
      expect(data[0].sales_channel_id).toBe(a.channel)
    })

    it("case 6, cart creation: a cart is created only in the key's own store", async () => {
      const noStore = await createKey("No store (test)", [])
      // Medusa refuses another store's channel for a key that has channels;
      // our guard covers the key without one, which Medusa lets through.
      for (const [key, sales_channel_id, code] of [
        [a.key, b.channel, undefined],
        [noStore, a.channel, "sales_channel_not_allowed"],
        [a.key, null, undefined],
      ] as const) {
        const res = await post(key, "/store/carts", {
          region_id: seed.region_ids.nl,
          sales_channel_id,
        })
        expect(res.status).toBe(400)
        if (code) expect(res.data.code).toBe(code)
      }
      const own = await post(a.key, "/store/carts", {
        region_id: seed.region_ids.nl,
        sales_channel_id: a.channel,
      })
      expect(own.status).toBe(200)
      expect(own.data.cart.sales_channel_id).toBe(a.channel)
    })

    it("admin price-list writes are refused, so no list can miss its store rule", async () => {
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "store-pricing-admin@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            {
              provider: "emailpass",
              entity_id: "store-pricing-admin@example.test",
            },
          ],
          app_metadata: { user_id: user.id },
        })
      const token = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      const admin = {
        validateStatus: () => true,
        headers: { authorization: `Bearer ${token}` },
      }
      const list = await api.get("/admin/price-lists", admin)
      expect(list.status).toBe(200)
      const created = await api.post(
        "/admin/price-lists",
        { title: "No rule", description: "Test", type: "sale", prices: [] },
        admin
      )
      expect(created.status).toBe(403)
      expect(created.data.code).toBe("price_lists_managed")
      const removed = await api.delete("/admin/price-lists/plist_none", admin)
      expect(removed.status).toBe(403)
    })

    it("case 7: a base price edit leaves both store prices unchanged", async () => {
      await setStorePrices()
      await updateProductVariantsWorkflow(container).run({
        input: {
          product_variants: [
            { id: variantId, prices: [{ currency_code: "eur", amount: 22 }] },
          ],
        },
      })
      // Store C has no price of its own, so it shows that the edit worked.
      await expectPagePrice(c.key, 22)
      for (const [store, amount] of [
        [a, STORE_A],
        [b, STORE_B],
      ] as const) {
        await expectPagePrice(store.key, amount)
        const { id } = await createCart(store.key)
        expect(linePrices(await addItem(store.key, id))).toEqual(line(amount))
      }
    })

    it("case 8, first half: without a store price the base price is shown", async () => {
      await setStorePrices()
      await expectPagePrice(c.key, BASE)
      const cart = await createCart(c.key, {
        items: [{ variant_id: variantId, quantity: 1 }],
      })
      expect(linePrices(cart)).toEqual(line(BASE))
    })

    it("case 9: removing the product from store A hides it only there", async () => {
      await setStorePrices()
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: a.channel, remove: [productId] },
      })
      const list = await get(
        a.key,
        `/store/products?handle=${HANDLE}&${market("nl")}`
      )
      expect(list.status).toBe(200)
      expect(list.data.products).toHaveLength(0)
      const detail = await get(
        a.key,
        `/store/products/${productId}?${market("nl")}`
      )
      expect(detail.status).toBe(404)
      const variants = await get(
        a.key,
        `/store/product-variants?id=${variantId}&${market("nl")}`
      )
      expect(variants.status).toBe(200)
      expect(variants.data.variants).toHaveLength(0)

      await expectPagePrice(b.key, STORE_B)
      const { id } = await createCart(b.key)
      expect(linePrices(await addItem(b.key, id))).toEqual(line(STORE_B))
    })
  },
})
