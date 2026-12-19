import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
  PriceListStatus,
  PriceListType,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  createPriceListsWorkflow,
  createSalesChannelsWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  createPromotionsWorkflow,
  updateCartPromotionsWorkflow,
  updateShippingOptionsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  applyTestEnv,
  bindMarginFloorFixture,
  FIXTURE_PORT,
  NL_ADDRESS,
  TEST_EMAIL,
  TEST_ENV,
} from "../helpers"
import { asValue } from "@medusajs/framework/awilix"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"
import { COST_SOURCE_KEY } from "../../src/workflows/pricing/cost-source"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import {
  seedDemo,
  SHIPPING_OPTION_NAME,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import type StoreLaunchModuleService from "../../src/modules/store-launch/service"

/**
 * AG-007-20 (owner rule P7, PROMPT-007 final report section "still open"):
 * promotions and channels outside the stores cannot sell a store product
 * below its store price. Real Postgres and Redis; Stripe is the local
 * FIXTURE server.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

const SKU = "DEMO-MUG-STD"
/** Demo shipping is free; a real fee shows it is part of the amount. */
const SHIPPING = 4.95

type Store = {
  name: string
  channel: string
  key: string
  keyId: string
  price: number
  url: string
}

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
    const stores: Store[] = []

    const request = (key: string) => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": key },
    })
    const get = (key: string, path: string) => api.get(path, request(key))
    const post = (key: string, path: string, body: unknown = {}) =>
      api.post(path, body, request(key))

    async function createStore(
      name: string,
      price: number,
      url: string
    ): Promise<Store> {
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
      return {
        name,
        channel,
        key: keys[0].token,
        keyId: keys[0].id,
        price,
        url,
      }
    }

    /** The store's price list and profile, as store setup leaves them. */
    async function setUpStore(store: Store) {
      // An override list, as store setup creates it (`type` is not in the
      // workflow's input type but reaches the pricing module).
      const list = {
        title: `${store.name} prices`,
        description: "Test store price",
        type: PriceListType.OVERRIDE,
        status: PriceListStatus.ACTIVE,
        rules: { sales_channel_id: [store.channel] },
        prices: [
          { variant_id: variantId, currency_code: "eur", amount: store.price },
        ],
      }
      const { result } = await createPriceListsWorkflow(container).run({
        input: { price_lists_data: [list] },
      })
      expect(result[0].type).toBe(PriceListType.OVERRIDE)
      await container
        .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
        .insertStoreProfile({
          sales_channel_id: store.channel,
          publishable_key_id: store.keyId,
          price_list_id: result[0].id,
          market: "nl",
          locales: ["nl"],
          storefront_url: store.url,
        } as never)
    }

    /** A guest cart with email, address and shipping; returns it priced. */
    async function readyCart(key: string) {
      const created = await post(key, "/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      const add = await post(key, `/store/carts/${id}/line-items`, {
        variant_id: variantId,
        quantity: 1,
      })
      expect(add.status).toBe(200)
      const upd = await post(key, `/store/carts/${id}`, {
        email: TEST_EMAIL,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      expect(upd.status).toBe(200)
      const opts = await get(key, `/store/shipping-options?cart_id=${id}`)
      expect(opts.status).toBe(200)
      const sm = await post(key, `/store/carts/${id}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      expect(sm.status).toBe(200)
      return sm.data.cart as {
        id: string
        total: number
        shipping_total: number
        items: { unit_price: number; quantity: number }[]
      }
    }

    const start = (key: string, cartId: string) =>
      post(key, `/store/ac/checkout/${cartId}/start`)

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "product_id", "manage_inventory"],
        filters: { sku: SKU },
      })
      variantId = data[0].id
      stores.push(
        await createStore("Store A (floor test)", 30, "https://a.example.test"),
        // Not a store: no profile, no store price list.
        await createStore("Side channel (floor test)", 0, "https://x.test")
      )
      for (const s of stores) {
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: s.channel, add: [data[0].product_id as string] },
        })
      }
      await setUpStore(stores[0])
      const options = await container
        .resolve(Modules.FULFILLMENT)
        .listShippingOptions({ name: SHIPPING_OPTION_NAME })
      await updateShippingOptionsWorkflow(container).run({
        input: options.map(({ id }) => ({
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
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code: "TENOFF",
              type: "standard",
              status: "active",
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
    })

    beforeEach(() => {
      stripe.reset()
    })

    // B130-06 margin floor. These run first and in order: the first uses the
    // real cost source (the demo variant has no supplier offer and the store
    // no cost profile), the last binds the fixture cost data that the P7
    // tests below sell with.
    const storeProfileId = async (channel: string) =>
      (
        await container
          .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
          .listStores()
      ).find((s) => s.sales_channel_id === channel)!.id

    it("refuses a store cart without cost data and opens one owner exception", async () => {
      const store = stores[0]
      for (let n = 0; n < 2; n++) {
        const cart = await readyCart(store.key)
        const refused = await start(store.key, cart.id)
        expect(refused.status).toBe(409)
        expect(refused.data.code).toBe("below_store_price")
      }
      expect(stripe.sessions.size).toBe(0)
      const { exceptions } = await container
        .resolve<any>(OPS_EXCEPTION_MODULE)
        .list({ store_id: await storeProfileId(store.channel) })
      const mine = exceptions.filter(
        (e: any) => e.subject_type === "variant" && e.subject_id === variantId
      )
      expect(mine).toHaveLength(1)
      expect(mine[0]).toMatchObject({
        kind: "price_changed",
        severity: "high",
        reason_code: "cost_data_missing",
        status: "open",
      })
      expect(mine[0].evidence).toMatchObject({
        variant_id: variantId,
        reason: "cost_data_missing",
        floor_bp: 2000,
      })
    })

    it("refuses a store cart whose cost data leaves less than 20 %", async () => {
      const store = stores[0]
      const source = bindMarginFloorFixture(container)
      // EUR 30.00 incl. 21 % VAT is 2479 net; a supplier cost of 2000
      // leaves 479 (about 19 %).
      container.register(
        COST_SOURCE_KEY,
        asValue({
          async derive(s: any, v: string, o: string | undefined) {
            const d = await source.derive(s, v, o)
            d.inputs.cost_model.components.supplier_cost.amount_minor = 2000
            return d
          },
        })
      )
      const cart = await readyCart(store.key)
      const refused = await start(store.key, cart.id)
      expect(refused.status).toBe(409)
      expect(refused.data.code).toBe("below_store_price")
      expect(stripe.sessions.size).toBe(0)
    })

    it("starts a store cart whose cost data keeps the floor", async () => {
      const store = stores[0]
      bindMarginFloorFixture(container)
      const cart = await readyCart(store.key)
      const started = await start(store.key, cart.id)
      expect(started.status).toBe(200)
      expect(stripe.sessions.size).toBe(1)
    })

    it("refuses a promotion on a store cart when applied, and the cart still starts", async () => {
      const store = stores[0]
      const cart = await readyCart(store.key)
      expect(cart.items[0].unit_price).toBe(store.price)

      const applied = await post(
        store.key,
        `/store/carts/${cart.id}/promotions`,
        {
          promo_codes: ["TENOFF"],
        }
      )
      // AG-007-20b (owner decision): store carts take no promotions at all.
      expect(applied.status).toBe(409)
      expect(applied.data.code).toBe("below_store_price")
      const after = await api.get(`/store/carts/${cart.id}`, request(store.key))
      expect(after.data.cart.discount_total).toBe(0)

      const started = await start(store.key, cart.id)
      expect(started.status).toBe(200)
      const session = [...stripe.sessions.values()][0]
      expect(session.amount_total).toBe(
        Math.round((store.price + SHIPPING) * 100)
      )
    })

    it("still refuses at checkout start a store cart that got a promotion by another path", async () => {
      const store = stores[0]
      const cart = await readyCart(store.key)
      await updateCartPromotionsWorkflow(container).run({
        input: { cart_id: cart.id, promo_codes: ["TENOFF"] },
      })
      const refused = await start(store.key, cart.id)
      expect(refused.status).toBe(409)
      expect(refused.data.code).toBe("below_store_price")
      expect(stripe.sessions.size).toBe(0)
    })

    it("lets a cart in a channel outside the stores take a promotion code", async () => {
      const side = stores[1]
      const cart = await readyCart(side.key)
      const applied = await post(
        side.key,
        `/store/carts/${cart.id}/promotions`,
        {
          promo_codes: ["TENOFF"],
        }
      )
      expect(applied.status).toBe(200)
    })

    it("refuses a store product sold through a channel outside the stores", async () => {
      const side = stores[1]
      const cart = await readyCart(side.key)
      const refused = await start(side.key, cart.id)
      expect(refused.status).toBe(409)
      expect(refused.data.code).toBe("below_store_price")
      expect(stripe.sessions.size).toBe(0)
    })

    // B140-08: an admin draft order becomes an order only at or above the
    // margin floor, like a store cart at checkout start.
    describe("admin draft orders (B140-08)", () => {
      let admin: { headers: Record<string, string> }
      const adminPost = (path: string, body: unknown = {}) =>
        api.post(path, body, { validateStatus: () => true, ...admin })

      beforeAll(async () => {
        const user = await container
          .resolve(Modules.USER)
          .createUsers({ email: "draft-floor@example.test" })
        admin = {
          headers: {
            authorization: `Bearer ${generateJwtToken(
              {
                actor_id: user.id,
                actor_type: "user",
                auth_identity_id: "authid_draft_floor",
                app_metadata: { user_id: user.id },
              },
              { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
            )}`,
          },
        }
      })

      async function draft(channel: string | undefined, unit_price?: number) {
        const created = await adminPost("/admin/draft-orders", {
          email: TEST_EMAIL,
          region_id: seed.region_ids.nl,
          ...(channel ? { sales_channel_id: channel } : {}),
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
          items: [
            {
              variant_id: variantId,
              quantity: 1,
              ...(unit_price === undefined ? {} : { unit_price }),
            },
          ],
        })
        expect(created.status).toBe(200)
        return created.data.draft_order.id as string
      }
      const convert = (id: string) =>
        adminPost(`/admin/draft-orders/${id}/convert-to-order`)
      const isDraft = async (id: string) => {
        const { data } = await container
          .resolve(ContainerRegistrationKeys.QUERY)
          .graph({
            entity: "order",
            fields: ["id", "is_draft_order", "status"],
            filters: { id },
          })
        return data[0].is_draft_order === true && data[0].status === "draft"
      }

      it("refuses a store draft order without cost data (real cost source)", async () => {
        container.register(COST_SOURCE_KEY, asValue(undefined))
        const id = await draft(stores[0].channel, stores[0].price)
        const refused = await convert(id)
        expect(refused.status).toBe(409)
        expect(refused.data.code).toBe("below_store_price")
        expect(await isDraft(id)).toBe(true)
      })

      it("refuses a draft order outside any store for a product no store has cost data for", async () => {
        container.register(COST_SOURCE_KEY, asValue(undefined))
        const id = await draft(undefined, stores[0].price)
        const refused = await convert(id)
        expect(refused.status).toBe(409)
        expect(await isDraft(id)).toBe(true)
      })

      it("refuses a store draft order below the floor, converts one that keeps it", async () => {
        const source = bindMarginFloorFixture(container)
        // As above: EUR 30.00 with a supplier cost of 2000 is about 19 %.
        container.register(
          COST_SOURCE_KEY,
          asValue({
            async derive(s: any, v: string, o: string | undefined) {
              const d = await source.derive(s, v, o)
              d.inputs.cost_model.components.supplier_cost.amount_minor = 2000
              return d
            },
          })
        )
        const low = await draft(stores[0].channel, stores[0].price)
        expect((await convert(low)).status).toBe(409)
        expect(await isDraft(low)).toBe(true)

        bindMarginFloorFixture(container)
        const ok = await draft(stores[0].channel, stores[0].price)
        const converted = await convert(ok)
        expect(converted.status).toBe(200)
        expect(await isDraft(ok)).toBe(false)
      })
    })
  },
})
