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
} from "@medusajs/medusa/core-flows"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  TEST_EMAIL,
  TEST_ENV,
  bindMarginFloorFixture,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import type StoreLaunchModuleService from "../../src/modules/store-launch/service"
import { STORE_REGISTRY_MODULE } from "../../src/modules/store-registry"
import type StoreRegistryModuleService from "../../src/modules/store-registry/service"
import { parseProvisionSpec } from "../../src/lib/store-registry"

/**
 * Store return URL per store (PROMPT-007 AG-007-05, product-lifecycle.md
 * section 7.2). Real Postgres and Redis; Stripe is the local FIXTURE server,
 * so these prove our code, not Stripe.
 */

applyTestEnv()
jest.setTimeout(120 * 1000)

const SKU = "DEMO-MUG-STD"
const URL_B = "https://store-b.example.test"
const URL_C = "https://store-c.example.test/shop"
const EVIL = "https://evil.example.test"

type Store = { channel: string; key: string; keyId: string }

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
    let demo: Store
    let b: Store
    let c: Store
    let bad: Store
    const logs: string[] = []

    const request = (key: string) => ({
      validateStatus: () => true,
      headers: { "x-publishable-api-key": key },
    })
    const get = (key: string, path: string) => api.get(path, request(key))
    const post = (key: string, path: string, body: unknown = {}) =>
      api.post(path, body, request(key))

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
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["product_id"],
        filters: { sku: SKU },
      })
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: channel, add: [data[0].product_id!] },
      })
      return { channel, key: keys[0].token, keyId: keys[0].id }
    }

    /** The demo mug's base price (demo-catalogue.ts). */
    const BASE_PRICE = 12.95

    async function addProfile(store: Store, storefront_url: string) {
      const stores =
        container.resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
      // A store sells only at its own price (AG-007-20): an override list at
      // the demo base price, so the demo channel (no profile) still may sell.
      const { result } = await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            {
              title: `${store.channel} prices`,
              description: "Test store price",
              type: PriceListType.OVERRIDE,
              status: PriceListStatus.ACTIVE,
              rules: { sales_channel_id: [store.channel] },
              prices: [
                {
                  variant_id: await variantId(),
                  currency_code: "eur",
                  amount: BASE_PRICE,
                },
              ],
            } as never,
          ],
        },
      })
      const listId = result[0].id
      // insertStoreProfile only checks the URL is non-empty, so a broken one
      // can be stored here: that is what the start route must refuse.
      const { store: profile } = await stores.insertStoreProfile({
        sales_channel_id: store.channel,
        publishable_key_id: store.keyId,
        price_list_id: listId,
        market: "nl",
        locales: ["nl"],
        storefront_url,
      } as never)
      return profile
    }

    async function variantId() {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: SKU },
      })
      return data[0].id as string
    }

    async function readyCart(key: string) {
      const created = await post(key, "/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(created.status).toBe(200)
      const id = created.data.cart.id as string
      const add = await post(key, `/store/carts/${id}/line-items`, {
        variant_id: await variantId(),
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
      return id
    }

    /** success_url and cancel_url of the Checkout Session behind the URL. */
    function sessionUrls(checkoutUrl: string) {
      const session = [...stripe.sessions.values()].find(
        (s) => s.url === checkoutUrl
      )
      expect(session).toBeDefined()
      return { success: session!.success_url, cancel: session!.cancel_url }
    }

    const expected = (base: string, ref: string) => ({
      success: `${base}/nl/checkout/return?ref=${ref}`,
      cancel: `${base}/nl/checkout/cancelled?ref=${ref}`,
    })

    beforeAll(async () => {
      container = getContainer()
      // B130-06: store carts need cost data that keeps the margin floor.
      bindMarginFloorFixture(container)
      seed = await seedDemo(container)
      demo = {
        channel: seed.sales_channel_id,
        key: seed.publishable_key,
        keyId: "",
      }
      b = await createStore("Store B (return url test)")
      c = await createStore("Store C (return url test)")
      bad = await createStore("Store broken (return url test)")
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
      for (const level of ["info", "warn", "error"] as const) {
        const original = logger[level].bind(logger)
        ;(logger as any)[level] = (msg: string, ...rest: any[]) => {
          logs.push(String(msg))
          return (original as (...a: any[]) => unknown)(msg, ...rest)
        }
      }
    })

    beforeEach(() => {
      stripe.reset()
      logs.length = 0
    })

    it("each store's Checkout Session returns to its own storefront; the demo store keeps STOREFRONT_URL", async () => {
      await addProfile(b, URL_B)
      await addProfile(c, `${URL_C}/`)
      for (const [store, base] of [
        [b, URL_B],
        [c, URL_C],
        [demo, TEST_ENV.STOREFRONT_URL],
      ] as const) {
        const res = await post(
          store.key,
          `/store/ac/checkout/${await readyCart(store.key)}/start`
        )
        expect(res.status).toBe(200)
        expect(sessionUrls(res.data.checkout_url)).toEqual(
          expected(base, res.data.order_ref)
        )
      }
    })

    it("no request field changes the URL: forged body and cart metadata", async () => {
      await addProfile(b, URL_B)
      const forged = {
        storefront_url: EVIL,
        return_base: EVIL,
        return_sig: "0".repeat(64),
        success_url: `${EVIL}/ok`,
        cancel_url: `${EVIL}/cancel`,
        data: { return_base: EVIL, storefront_url: EVIL },
        metadata: { storefront_url: EVIL, return_base: EVIL },
      }
      for (const [store, base] of [
        [b, URL_B],
        [demo, TEST_ENV.STOREFRONT_URL],
      ] as const) {
        const cartId = await readyCart(store.key)
        // The store API refuses cart metadata (middlewares.ts), so it is
        // written directly: start must ignore it all the same.
        await container.resolve(Modules.CART).updateCarts(cartId, {
          metadata: { storefront_url: EVIL, return_base: EVIL },
        })
        const res = await post(
          store.key,
          `/store/ac/checkout/${cartId}/start?return_base=${encodeURIComponent(EVIL)}`,
          forged
        )
        expect(res.status).toBe(200)
        expect(sessionUrls(res.data.checkout_url)).toEqual(
          expected(base, res.data.order_ref)
        )
      }
      for (const s of stripe.sessions.values()) {
        expect(JSON.stringify(s)).not.toContain("evil")
      }
    })

    it("an invalid store URL refuses start with 409 and no Checkout Session; the log has IDs only", async () => {
      const profile = await addProfile(bad, "javascript:alert(1)")
      const cartId = await readyCart(bad.key)
      const res = await post(bad.key, `/store/ac/checkout/${cartId}/start`)
      expect(res.status).toBe(409)
      expect(res.data.code).toBe("store_misconfigured")
      expect(stripe.sessions.size).toBe(0)
      const line = logs.find((l) => l.includes("start.return_url_invalid"))
      expect(line).toBeDefined()
      expect(line).toContain(cartId)
      expect(line).toContain(profile.id)
      expect(line).not.toContain("javascript")
    })

    it("a store URL changed after start is not reused: the next start gets a new session for the new URL", async () => {
      const profile = await addProfile(b, URL_B)
      const cartId = await readyCart(b.key)
      const first = await post(b.key, `/store/ac/checkout/${cartId}/start`)
      expect(first.status).toBe(200)
      expect(sessionUrls(first.data.checkout_url).success).toContain(URL_B)

      const again = await post(b.key, `/store/ac/checkout/${cartId}/start`)
      expect(again.status).toBe(200)
      expect(again.data.checkout_url).toBe(first.data.checkout_url)

      const moved = "https://store-b-new.example.test"
      const manager = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      await manager.raw(
        `update "store_profile" set "storefront_url" = ? where "id" = ?`,
        [moved, profile.id]
      )
      const third = await post(b.key, `/store/ac/checkout/${cartId}/start`)
      expect(third.status).toBe(200)
      expect(third.data.checkout_url).not.toBe(first.data.checkout_url)
      expect(sessionUrls(third.data.checkout_url)).toEqual(
        expected(moved, third.data.order_ref)
      )
      expect(logs.some((l) => l.includes("return_url_changed"))).toBe(true)
    })

    describe("paused and archived stores (AG-014-02)", () => {
      async function register(store: Store, name: string) {
        const registry = container.resolve<StoreRegistryModuleService>(
          STORE_REGISTRY_MODULE
        )
        const { entry } = await registry.createEntry({
          store_id: `acstore_${store.channel.slice(3, 15).toLowerCase()}`,
          sales_channel_id: store.channel,
          spec: parseProvisionSpec({
            name,
            brand: name,
            niche: "kitchen tools",
            markets: ["nl"],
            languages: ["nl-NL"],
            currencies: ["eur"],
            storefront_url: URL_B,
            policy_refs: {
              terms: "t1",
              privacy: "p1",
              returns: "r1",
              imprint: "i1",
            },
          }).spec,
          actor: { type: "admin", id: "user_test" },
        })
        return entry.store_id
      }
      const setStatus = (store_id: string, status: string) =>
        container
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw(
            `update "store_registry_entry" set "status" = ? where "store_id" = ?`,
            [status, store_id]
          )

      it("a cart opened while the store was active cannot start checkout once it is paused or archived; recovery works again", async () => {
        const store = await createStore("Store paused (guard test)")
        await addProfile(store, URL_B)
        const storeId = await register(store, "Store paused")
        await setStatus(storeId, "active")
        const cartId = await readyCart(store.key)
        for (const status of ["paused", "archived"]) {
          await setStatus(storeId, status)
          const res = await post(
            store.key,
            `/store/ac/checkout/${cartId}/start`
          )
          expect(res.status).toBe(409)
          expect(res.data.code).toBe("store_not_active")
        }
        expect(stripe.sessions.size).toBe(0)
        await setStatus(storeId, "active")
        const ok = await post(store.key, `/store/ac/checkout/${cartId}/start`)
        expect(ok.status).toBe(200)
      })
    })
  },
})
