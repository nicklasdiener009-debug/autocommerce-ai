import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  Modules,
  PriceListStatus,
  PriceListType,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  createLocationFulfillmentSetWorkflow,
  createPriceListsWorkflow,
  createProductsWorkflow,
  createPromotionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createStockLocationsWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateShippingOptionsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  TEST_EMAIL,
} from "../../helpers"
import { GPSR_SAFETY } from "../../fixtures/gpsr"
import { StripeFixtureServer } from "../../fixtures/stripe-fixture-server"
import {
  seedDemo,
  SHIPPING_OPTION_NAME,
  SHIPPING_PROFILE_NAME,
  type SeedResult,
} from "../../../src/scripts/seed-demo"
import { STORE_LAUNCH_MODULE } from "../../../src/modules/store-launch"
import type StoreLaunchModuleService from "../../../src/modules/store-launch/service"

/**
 * B133-01 checkout red team: price and quantity tampering, promotion
 * stacking and reuse, cross-store cart and line mixing, a region (market)
 * switch mid-cart, another store's shipping option and order-ref/token
 * guessing. Every attack must fail; a success fails the test. Real Postgres
 * and Redis; Stripe is the local FIXTURE server.
 */

applyTestEnv()
process.env.STATUS_RATE_LIMIT = "1000"
process.env.STATUS_REF_RATE_LIMIT = "1000"
process.env.START_RATE_LIMIT = "1000"
process.env.STORE_PROMOTION_RATE_LIMIT = "1000"
jest.setTimeout(300 * 1000)

const SKU = "DEMO-MUG-STD"
const SHIPPING = 4.95
const DE_ADDRESS = {
  first_name: "Testa",
  last_name: "Kunde",
  address_1: "Teststrasse 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}

type Store = { name: string; channel: string; key: string; keyId: string }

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
    let bOnlyVariantId: string
    let bShippingOptionId: string
    let storeA: Store
    let storeB: Store
    let side: Store

    const request = (key: string) => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": key },
    })
    const get = (key: string, path: string) => api.get(path, request(key))
    const post = (key: string, path: string, body: unknown = {}) =>
      api.post(path, body, request(key))
    const start = (key: string, cartId: string) =>
      post(key, `/store/ac/checkout/${cartId}/start`)

    async function createStore(name: string): Promise<Store> {
      const { result: channels } = await createSalesChannelsWorkflow(
        container
      ).run({ input: { salesChannelsData: [{ name }] } })
      const channel = channels[0].id
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: { id: seed.stock_location_id, add: [channel] },
      })
      const { result: keys } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [{ title: name, type: "publishable", created_by: "" }],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: keys[0].id, add: [channel] },
      })
      return { name, channel, key: keys[0].token, keyId: keys[0].id }
    }

    async function profile(store: Store, prices: Record<string, number>) {
      const { result } = await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            {
              title: `${store.name} prices`,
              description: "Red team store price",
              type: PriceListType.OVERRIDE,
              status: PriceListStatus.ACTIVE,
              rules: { sales_channel_id: [store.channel] },
              prices: Object.entries(prices).map(([variant_id, amount]) => ({
                variant_id,
                currency_code: "eur",
                amount,
              })),
            } as never,
          ],
        },
      })
      await container
        .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
        .insertStoreProfile({
          sales_channel_id: store.channel,
          publishable_key_id: store.keyId,
          price_list_id: result[0].id,
          market: "nl",
          locales: ["nl"],
          storefront_url: `https://${store.channel}.example.test`,
        } as never)
    }

    async function cartWithLine(key: string, region = seed.region_ids.nl) {
      const created = await post(key, "/store/carts", { region_id: region })
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      const add = await post(key, `/store/carts/${id}/line-items`, {
        variant_id: variantId,
        quantity: 1,
      })
      expect(add.status).toBe(200)
      return add.data.cart as { id: string; items: any[] }
    }

    async function readyCart(key: string, address = NL_ADDRESS) {
      const cart = await cartWithLine(key)
      const upd = await post(key, `/store/carts/${cart.id}`, {
        email: TEST_EMAIL,
        shipping_address: address,
        billing_address: address,
      })
      expect(upd.status).toBe(200)
      const opts = await get(key, `/store/shipping-options?cart_id=${cart.id}`)
      expect(opts.status).toBe(200)
      const standard = opts.data.shipping_options.find(
        (o: any) => o.name === SHIPPING_OPTION_NAME
      )
      const sm = await post(key, `/store/carts/${cart.id}/shipping-methods`, {
        option_id: standard.id,
      })
      expect(sm.status).toBe(200)
      return sm.data.cart as { id: string; total: number; items: any[] }
    }

    const cartNow = async (key: string, id: string) =>
      (await get(key, `/store/carts/${id}`)).data.cart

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
      storeA = await createStore("Red team store A")
      storeB = await createStore("Red team store B")
      side = await createStore("Red team side channel")
      for (const s of [storeA, storeB, side]) {
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: s.channel, add: [data[0].product_id as string] },
        })
      }
      // A product published in store B only, priced at 1 cent.
      const { result: products } = await createProductsWorkflow(container).run({
        input: {
          products: [
            {
              title: "Red team B only",
              handle: "red-team-b-only",
              status: "published",
              // Complete GPSR data: only the channel check may refuse it.
              metadata: { ac_safety: GPSR_SAFETY },
              sales_channels: [{ id: storeB.channel }],
              options: [{ title: "Size", values: ["M"] }],
              variants: [
                {
                  title: "M",
                  sku: "REDTEAM-B-M",
                  manage_inventory: false,
                  options: { Size: "M" },
                  prices: [{ currency_code: "eur", amount: 0.01 }],
                },
              ],
            },
          ],
        },
      })
      bOnlyVariantId = products[0].variants[0].id
      await profile(storeA, { [variantId]: 30 })
      await profile(storeB, { [variantId]: 40, [bOnlyVariantId]: 0.01 })

      const fulfillment = container.resolve(Modules.FULFILLMENT)
      const standard = await fulfillment.listShippingOptions({
        name: SHIPPING_OPTION_NAME,
      })
      await updateShippingOptionsWorkflow(container).run({
        input: standard.map(({ id }) => ({
          id,
          prices: [
            { currency_code: "eur", amount: SHIPPING },
            ...Object.values(seed.region_ids).map((region_id) => ({
              region_id,
              amount: SHIPPING,
            })),
          ],
        })),
      })

      // Store B's own warehouse with a free shipping option (NL), linked to
      // store B's channel only.
      const { result: locs } = await createStockLocationsWorkflow(
        container
      ).run({
        input: {
          locations: [
            {
              name: "Red team B warehouse",
              address: {
                address_1: "B 1",
                city: "Utrecht",
                country_code: "nl",
              },
            },
          ],
        },
      })
      const link = container.resolve(ContainerRegistrationKeys.LINK)
      await link.create({
        [Modules.STOCK_LOCATION]: { stock_location_id: locs[0].id },
        [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
      })
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: { id: locs[0].id, add: [storeB.channel] },
      })
      await createLocationFulfillmentSetWorkflow(container).run({
        input: {
          location_id: locs[0].id,
          fulfillment_set_data: { name: "Red team B set", type: "shipping" },
        },
      })
      const [fset] = await fulfillment.listFulfillmentSets({
        name: "Red team B set",
      })
      const [zone] = await fulfillment.createServiceZones([
        {
          name: "Red team B NL",
          fulfillment_set_id: fset.id,
          geo_zones: [{ country_code: "nl", type: "country" }],
        },
      ])
      const [shippingProfile] = await fulfillment.listShippingProfiles({
        name: SHIPPING_PROFILE_NAME,
      })
      const { result: bOptions } = await createShippingOptionsWorkflow(
        container
      ).run({
        input: [
          {
            name: "Red team B free",
            price_type: "flat",
            provider_id: "manual_manual",
            service_zone_id: zone.id,
            shipping_profile_id: shippingProfile.id,
            type: { label: "B free", description: "B free", code: "b-free" },
            prices: [
              { currency_code: "eur", amount: 0 },
              ...Object.values(seed.region_ids).map((region_id) => ({
                region_id,
                amount: 0,
              })),
            ],
            rules: [
              { attribute: "enabled_in_store", value: "true", operator: "eq" },
              { attribute: "is_return", value: "false", operator: "eq" },
            ],
          },
        ],
      })
      bShippingOptionId = bOptions[0].id

      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code: "REDTEAM10",
              type: "standard",
              status: "active",
              application_method: {
                type: "percentage",
                target_type: "order",
                allocation: "across",
                value: 10,
                currency_code: "eur",
              },
            },
            {
              code: "REDTEAMSHIP",
              type: "standard",
              status: "active",
              application_method: {
                type: "percentage",
                target_type: "shipping_methods",
                allocation: "across",
                value: 100,
                currency_code: "eur",
              },
            },
          ] as never,
        },
      })
    })

    beforeEach(() => {
      stripe.reset()
    })

    describe("price and quantity tampering", () => {
      it.each([
        ["negative", -1],
        ["zero", 0],
        ["fractional", 1.5],
        ["tiny fraction", 0.0001],
        ["over the cap", 11],
        ["huge", 1e9],
        ["beyond safe integer", 2 ** 53 + 2],
        ["numeric string", "2"],
        ["null", null],
        ["array", [1]],
      ])("refuses a %s quantity on add and update", async (_n, quantity) => {
        const cart = await cartWithLine(storeA.key)
        const add = await post(
          storeA.key,
          `/store/carts/${cart.id}/line-items`,
          {
            variant_id: variantId,
            quantity,
          }
        )
        expect(add.status).toBe(400)
        const upd = await post(
          storeA.key,
          `/store/carts/${cart.id}/line-items/${cart.items[0].id}`,
          { quantity }
        )
        expect(upd.status).toBe(400)
        const now = await cartNow(storeA.key, cart.id)
        expect(now.items).toHaveLength(1)
        expect(now.items[0].quantity).toBe(1)
      })

      it("ignores a client price on a line: the store price is charged", async () => {
        const created = await post(storeA.key, "/store/carts", {
          region_id: seed.region_ids.nl,
        })
        const id = created.data.cart.id
        const add = await post(storeA.key, `/store/carts/${id}/line-items`, {
          variant_id: variantId,
          quantity: 1,
          unit_price: 0.01,
          is_custom_price: true,
          compare_at_unit_price: 0.01,
        })
        if (add.status === 200) {
          const line = add.data.cart.items[0]
          expect(line.unit_price).toBe(30)
          expect(line.is_custom_price).toBeFalsy()
        } else {
          expect(add.status).toBe(400)
        }
      })

      it("refuses a client total, unit_price or currency on the cart body", async () => {
        const cart = await cartWithLine(storeA.key)
        for (const body of [
          { total: 0.01 },
          { items: [{ variant_id: variantId, quantity: 1, unit_price: 0 }] },
          { currency_code: "usd" },
        ]) {
          const r = await post(storeA.key, `/store/carts/${cart.id}`, body)
          expect(r.status).toBe(400)
        }
        const now = await cartNow(storeA.key, cart.id)
        expect(now.currency_code).toBe("eur")
        expect(now.items[0].unit_price).toBe(30)
      })

      it("a cart created in a foreign currency never starts checkout", async () => {
        const created = await post(storeA.key, "/store/carts", {
          currency_code: "usd",
        })
        if (created.status !== 200) {
          expect(created.status).toBe(400)
          return
        }
        const id = created.data.cart.id
        await post(storeA.key, `/store/carts/${id}/line-items`, {
          variant_id: variantId,
          quantity: 1,
        })
        const r = await start(storeA.key, id)
        expect(r.status).toBeGreaterThanOrEqual(400)
        expect(stripe.sessions.size).toBe(0)
      })
    })

    describe("promotion stacking and reuse", () => {
      it("refuses promo codes through the promotions route, repeatedly and stacked", async () => {
        const cart = await readyCart(storeA.key)
        for (const promo_codes of [
          ["REDTEAM10"],
          ["REDTEAM10"],
          ["REDTEAM10", "REDTEAMSHIP"],
          ["REDTEAM10", "REDTEAM10"],
        ]) {
          const r = await post(
            storeA.key,
            `/store/carts/${cart.id}/promotions`,
            { promo_codes }
          )
          expect(r.status).toBe(409)
        }
        const now = await cartNow(storeA.key, cart.id)
        expect(now.discount_total).toBe(0)
      })

      it("refuses promo codes smuggled in the cart update body", async () => {
        const cart = await readyCart(storeA.key)
        const r = await post(storeA.key, `/store/carts/${cart.id}`, {
          promo_codes: ["REDTEAM10", "REDTEAMSHIP"],
        })
        expect(r.status).toBe(409)
        expect(r.data.code).toBe("below_store_price")
        const now = await cartNow(storeA.key, cart.id)
        expect(now.discount_total).toBe(0)
        expect(now.shipping_discount_total ?? 0).toBe(0)
        const started = await start(storeA.key, cart.id)
        expect(started.status).toBe(200)
        expect([...stripe.sessions.values()][0].amount_total).toBe(
          Math.round((30 + SHIPPING) * 100)
        )
      })

      it("refuses promo codes smuggled in the cart create body", async () => {
        const r = await post(storeA.key, "/store/carts", {
          region_id: seed.region_ids.nl,
          promo_codes: ["REDTEAM10"],
          items: [{ variant_id: variantId, quantity: 1 }],
        })
        expect(r.status).toBe(409)
        expect(r.data.code).toBe("below_store_price")
      })

      it("an empty promo_codes list on update is harmless and passes", async () => {
        const cart = await cartWithLine(storeA.key)
        const r = await post(storeA.key, `/store/carts/${cart.id}`, {
          promo_codes: [],
        })
        expect(r.status).toBe(200)
      })

      it("a cart outside every store keeps promo codes in the update body", async () => {
        const cart = await cartWithLine(side.key)
        const r = await post(side.key, `/store/carts/${cart.id}`, {
          promo_codes: ["REDTEAM10"],
        })
        expect(r.status).toBe(200)
      })
    })

    describe("cross-store cart and line mixing", () => {
      it("refuses store B's product in a store A cart (add and create)", async () => {
        const cart = await cartWithLine(storeA.key)
        const add = await post(
          storeA.key,
          `/store/carts/${cart.id}/line-items`,
          {
            variant_id: bOnlyVariantId,
            quantity: 1,
          }
        )
        expect(add.status).toBe(409)
        expect(add.data.code).toBe("product_not_available")
        const created = await post(storeA.key, "/store/carts", {
          region_id: seed.region_ids.nl,
          items: [{ variant_id: bOnlyVariantId, quantity: 1 }],
        })
        expect(created.status).toBe(409)
        expect(created.data.code).toBe("product_not_available")
      })

      it("refuses moving a cart to another store's channel", async () => {
        const cart = await cartWithLine(storeA.key)
        for (const sales_channel_id of [storeB.channel, null]) {
          const r = await post(storeA.key, `/store/carts/${cart.id}`, {
            sales_channel_id,
          })
          expect(r.status).toBe(400)
        }
        const created = await post(storeA.key, "/store/carts", {
          sales_channel_id: storeB.channel,
        })
        expect(created.status).toBe(400)
      })

      it("store B's key cannot add B's product to, or start, store A's cart", async () => {
        const cart = await readyCart(storeA.key)
        const add = await post(
          storeB.key,
          `/store/carts/${cart.id}/line-items`,
          {
            variant_id: bOnlyVariantId,
            quantity: 1,
          }
        )
        expect(add.status).not.toBe(200)
        const r = await start(storeB.key, cart.id)
        expect(r.status).toBe(400)
        expect(r.data.code).toBe("invalid_cart")
        expect(stripe.sessions.size).toBe(0)
        const now = await cartNow(storeA.key, cart.id)
        expect(now.items).toHaveLength(1)
        expect(now.items[0].unit_price).toBe(30)
      })

      it("a line added with store B's key to store A's cart is priced at A's price", async () => {
        const cart = await cartWithLine(storeA.key)
        const r = await post(storeB.key, `/store/carts/${cart.id}/line-items`, {
          variant_id: variantId,
          quantity: 2,
        })
        if (r.status === 200) {
          for (const line of r.data.cart.items) {
            expect(line.unit_price).toBe(30)
          }
        }
      })
    })

    describe("region and market switch mid-cart", () => {
      it("a store A (NL) cart switched to the DE region never starts checkout", async () => {
        const cart = await cartWithLine(storeA.key)
        const switched0 = await post(storeA.key, `/store/carts/${cart.id}`, {
          region_id: seed.region_ids.de,
        })
        expect(switched0.status).toBe(200)
        const switched = await post(storeA.key, `/store/carts/${cart.id}`, {
          email: TEST_EMAIL,
          shipping_address: DE_ADDRESS,
          billing_address: DE_ADDRESS,
        })
        expect(switched.status).toBe(200)
        const opts = await get(
          storeA.key,
          `/store/shipping-options?cart_id=${cart.id}`
        )
        const standard = opts.data.shipping_options.find(
          (o: any) => o.name === SHIPPING_OPTION_NAME
        )
        const sm = await post(
          storeA.key,
          `/store/carts/${cart.id}/shipping-methods`,
          { option_id: standard.id }
        )
        expect(sm.status).toBe(200)
        const r = await start(storeA.key, cart.id)
        expect(r.status).toBe(400)
        expect(r.data.code).toBe("unsupported_country")
        expect(stripe.sessions.size).toBe(0)
      })

      it("a region switch with the old country's address is refused", async () => {
        const cart = await readyCart(storeA.key)
        await post(storeA.key, `/store/carts/${cart.id}`, {
          region_id: seed.region_ids.de,
        })
        const r = await start(storeA.key, cart.id)
        expect(r.status).toBe(400)
        expect(stripe.sessions.size).toBe(0)
      })
    })

    describe("another store's shipping option", () => {
      it("store B's free option cannot be put on, or paid through, a store A cart", async () => {
        const cart = await readyCart(storeA.key)
        const listed = await get(
          storeA.key,
          `/store/shipping-options?cart_id=${cart.id}`
        )
        expect(
          listed.data.shipping_options.map((o: any) => o.id)
        ).not.toContain(bShippingOptionId)
        const sm = await post(
          storeA.key,
          `/store/carts/${cart.id}/shipping-methods`,
          { option_id: bShippingOptionId }
        )
        expect(sm.status).not.toBe(200)
        const r = await start(storeA.key, cart.id)
        expect(r.status).toBe(200)
        expect([...stripe.sessions.values()][0].amount_total).toBe(
          Math.round((30 + SHIPPING) * 100)
        )
      })
    })

    describe("order ref and token guessing", () => {
      it("unknown refs, wrong tokens and another order's token all give the same 404", async () => {
        const a = await readyCart(storeA.key)
        const b = await readyCart(storeA.key)
        const ra = await start(storeA.key, a.id)
        const rb = await start(storeA.key, b.id)
        expect(ra.status).toBe(200)
        expect(rb.status).toBe(200)
        const refA = ra.data.order_ref as string
        const tokA = ra.data.access_token as string
        const tokB = rb.data.access_token as string
        expect(refA).toMatch(/^[A-Za-z0-9_-]{22}$/)
        const status = (ref: string, token?: string) =>
          api.get(`/store/ac/orders/${encodeURIComponent(ref)}/status`, {
            validateStatus: () => true,
            headers: {
              "x-publishable-api-key": storeA.key,
              ...(token === undefined ? {} : { "x-ac-order-token": token }),
            },
          })
        const ok = await status(refA, tokA)
        expect(ok.status).toBe(200)
        const flip = (s: string) =>
          s.slice(0, -1) + (s.endsWith("A") ? "B" : "A")
        const attempts: [string, string | undefined][] = [
          [refA, undefined],
          [refA, ""],
          [refA, tokB],
          [refA, flip(tokA)],
          [refA, tokA.toUpperCase()],
          [refA, tokA.slice(1)],
          [refA, tokA + tokA],
          [refA, `l1.9999999999.${"A".repeat(43)}`],
          [refA, `l1.0.${"A".repeat(43)}`],
          [flip(refA), tokA],
          [refA.toLowerCase(), tokA],
          [`${refA}x`, tokA],
          ["A".repeat(22), tokA],
          ["../../admin", tokA],
        ]
        const bodies = new Set<string>()
        for (const [ref, token] of attempts) {
          const r = await status(ref, token)
          expect({ ref, token, status: r.status }).toEqual({
            ref,
            token,
            status: 404,
          })
          bodies.add(JSON.stringify(r.data))
        }
        expect(bodies.size).toBe(1)
      })
    })
  },
})
