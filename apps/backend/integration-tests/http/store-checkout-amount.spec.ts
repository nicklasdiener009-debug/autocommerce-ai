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
  createPriceListsWorkflow,
  createSalesChannelsWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateShippingOptionsWorkflow,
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
import {
  seedDemo,
  SHIPPING_OPTION_NAME,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import type StoreLaunchModuleService from "../../src/modules/store-launch/service"

/**
 * Spike case 5 (docs/org/reports/PROMPT-007/multi-store-pricing-spike.md
 * section 3.1, product-lifecycle.md section 7.2): the amount sent to Stripe
 * and the order total per store. Two stores sell the same variant at 25.00
 * and 30.00 (the demo mug, base price lower). Real Postgres and Redis; Stripe is the local FIXTURE server and
 * the webhook is signed locally, so this proves our code, not Stripe.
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
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        validateStatus: () => true,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })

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

    async function orderFor(cartId: string) {
      const [link] = await ordersForCart(container, cartId)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "order",
        fields: [
          "id",
          "total",
          "currency_code",
          "sales_channel_id",
          "shipping_total",
          "items.unit_price",
          "items.quantity",
        ],
        filters: { id: link.order_id },
      })
      // Plain numbers instead of Medusa's BigNumber objects.
      return JSON.parse(JSON.stringify(data[0]))
    }

    const cents = (amount: number) => Math.round(amount * 100)

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      stores.push(
        await createStore(
          "Store A (amount test)",
          25,
          "https://a.example.test"
        ),
        await createStore("Store B (amount test)", 30, "https://b.example.test")
      )
      // The demo mug: inventory managed and in stock, as start requires.
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "product_id", "manage_inventory"],
        filters: { sku: SKU },
      })
      expect(data[0].manage_inventory).toBe(true)
      variantId = data[0].id
      for (const store of stores) {
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: store.channel, add: [data[0].product_id as string] },
        })
      }

      const options = await container
        .resolve(Modules.FULFILLMENT)
        .listShippingOptions({ name: SHIPPING_OPTION_NAME })
      expect(options.length).toBeGreaterThan(0)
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
    })

    beforeEach(() => {
      stripe.reset()
    })

    it("case 5: each store's key sends its own price plus shipping to Stripe, and the paid order total equals that amount", async () => {
      for (const store of stores) {
        await setUpStore(store)
      }
      const amounts: number[] = []
      for (const store of stores) {
        const cart = await readyCart(store.key)
        expect(cart.items.map((i) => [i.unit_price, i.quantity])).toEqual([
          [store.price, 1],
        ])
        expect(cart.shipping_total).toBe(SHIPPING)
        expect(cart.total).toBe(store.price + SHIPPING)

        const started = await post(
          store.key,
          `/store/ac/checkout/${cart.id}/start`
        )
        expect(started.status).toBe(200)
        const session = [...stripe.sessions.values()].find(
          (s) => s.url === started.data.checkout_url
        )
        expect(session).toBeDefined()
        expect(session!.currency).toBe("eur")
        expect(session!.livemode).toBe(false)
        expect(session!.amount_total).toBe(cents(store.price + SHIPPING))
        // The return URL is the store's own (wave 2, AG-007-05).
        const ref = started.data.order_ref as string
        expect({
          success: session!.success_url,
          cancel: session!.cancel_url,
        }).toEqual({
          success: `${store.url}/nl/checkout/return?ref=${ref}`,
          cancel: `${store.url}/nl/checkout/cancelled?ref=${ref}`,
        })
        amounts.push(session!.amount_total)

        const { payload, header } = signedEvent(
          "checkout.session.completed",
          stripe.markPaid(session!.id)
        )
        expect((await deliver(payload, header)).status).toBe(200)
        await waitFor(
          async () => (await ordersForCart(container, cart.id)).length > 0
        )
        const order = await orderFor(cart.id)
        expect(order.sales_channel_id).toBe(store.channel)
        expect(order.currency_code).toBe("eur")
        expect(order.items.map((i: any) => [i.unit_price, i.quantity])).toEqual(
          [[store.price, 1]]
        )
        expect(cents(order.total)).toBe(session!.amount_total)
        expect(order.shipping_total).toBe(SHIPPING)

        // The customer's status page shows the same total.
        const shown = await waitFor(async () => {
          const res = await api.get(`/store/ac/orders/${ref}/status`, {
            validateStatus: () => true,
            headers: {
              "x-publishable-api-key": store.key,
              "x-ac-order-token": started.data.access_token,
            },
          })
          return res.data?.state === "paid" ? res.data : undefined
        })
        expect(cents(shown.order.total)).toBe(session!.amount_total)
        // MP-2C-04: the page's totals add up in cents, VAT included, and
        // every amount is a whole cent in major units (Medusa's own
        // `subtotal` is items and shipping without VAT, unrounded).
        const o = shown.order
        expect(cents(o.subtotal)).toBe(cents(store.price))
        expect(cents(o.shipping_total)).toBe(cents(SHIPPING))
        expect(cents(o.subtotal) + cents(o.shipping_total)).toBe(
          cents(o.total)
        )
        expect(
          cents(o.items.reduce((a: number, i: any) => a + i.total, 0))
        ).toBe(cents(o.subtotal))
        for (const x of [o.subtotal, o.shipping_total, o.tax_total, o.total])
          expect(Math.abs(x * 100 - cents(x))).toBeLessThan(1e-6)
        // 21 % VAT contained in the total, rounded once on the order.
        expect(cents(o.tax_total)).toBe(
          Math.round((cents(o.total) * 21) / 121)
        )
      }
      // Same variant, same shipping: the two amounts differ by the prices.
      expect(amounts[1] - amounts[0]).toBe(cents(30 - 25))
      expect(stripe.sessions.size).toBe(2)
    })
  },
})
