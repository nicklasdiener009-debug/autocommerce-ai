import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/medusa/core-flows"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { DEMO_PRODUCTS } from "../../src/scripts/demo-catalogue"
import {
  seedDemo,
  store2PriceMinor,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { storeSetup } from "../../src/modules/store-launch/setup"
import { normalizeReturnBase } from "../../src/modules/stripe-checkout/return-url"
import { sellerFromEnv } from "../../src/lib/invoicing/seller"

/**
 * Third-store onboarding rehearsal (B150-01): a third store through the same
 * StoreSetup path as POST /admin/ac/stores. Per-store storefront origin and
 * catalogue resolve by the store's own channel and key. The invoice seller
 * fixture is read from the launch environment.
 */

applyTestEnv()
process.env.STORE_READ_CACHE_TTL_MS = "0"
jest.setTimeout(180 * 1000)

const THIRD_URL = "https://third.example.test"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let third: { sales_channel_id: string; id: string; key: string }

    const catalogue = async (key: string, region: string) => {
      const res = await api.get(
        `/store/products?limit=50&region_id=${region}&country_code=nl&fields=handle,*variants.calculated_price`,
        {
          validateStatus: () => true,
          headers: { "x-publishable-api-key": key },
        }
      )
      expect(res.status).toBe(200)
      return new Map<string, number[]>(
        res.data.products.map((p: any) => [
          p.handle,
          p.variants
            .map((v: any) => v.calculated_price.calculated_amount)
            .sort((a: number, b: number) => a - b),
        ])
      )
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, { secondStore: true })
      const { store } = await storeSetup(container).createStore({
        name: "AutoCommerce Demo Third",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: THIRD_URL,
        stock_location_id: seed.stock_location_id,
      })
      const k = await container
        .resolve(Modules.API_KEY)
        .retrieveApiKey(store.publishable_key_id)
      third = {
        id: store.id,
        sales_channel_id: store.sales_channel_id,
        key: k.token,
      }
    })

    it("the third store has its own channel, key and storefront origin", async () => {
      const second = seed.store2!
      expect(
        new Set([
          seed.sales_channel_id,
          second.sales_channel_id,
          third.sales_channel_id,
        ]).size
      ).toBe(3)
      expect(
        new Set([seed.publishable_key, second.publishable_key, third.key]).size
      ).toBe(3)
      // The first demo channel predates StoreSetup and has no profile.
      const profiles = container.resolve<any>("store_launch")
      const all = await profiles.listStores()
      expect(all).toHaveLength(2)
      expect(new Set(all.map((p: any) => p.sales_channel_id)).size).toBe(2)
      expect(new Set(all.map((p: any) => p.publishable_key_id)).size).toBe(2)
      const t = await profiles.findStoreByChannel(third.sales_channel_id)
      expect(t.id).toBe(third.id)
      expect(normalizeReturnBase(t.storefront_url)).toBe(THIRD_URL)
      const s2 = await profiles.findStoreByChannel(
        seed.store2!.sales_channel_id
      )
      expect(normalizeReturnBase(s2.storefront_url)).not.toBe(THIRD_URL)
    })

    it("isolates third-store links and keeps the second store's price override local", async () => {
      const nl = seed.region_ids.nl
      const second = seed.store2!
      expect((await catalogue(third.key, nl)).size).toBe(0)
      // The mug has a store-2 override. The cap must remain absent in store 2.
      const handles = ["demo-cap", "demo-mug"]
      const products = await container
        .resolve(Modules.PRODUCT)
        .listProducts({ handle: handles })
      expect(products.map((p) => p.handle).sort()).toEqual(handles)
      await linkProductsToSalesChannelWorkflow(container).run({
        input: {
          id: third.sales_channel_id,
          add: products.map((p) => p.id),
        },
      })
      const one = await catalogue(seed.publishable_key, nl)
      const two = await catalogue(second.publishable_key, nl)
      const three = await catalogue(third.key, nl)
      const published = DEMO_PRODUCTS.filter((p) => p.status === "published")
        .map((p) => p.handle)
        .sort()
      expect([...one.keys()].sort()).toEqual(published)
      expect(one.has("demo-poster")).toBe(false)
      expect([...two.keys()].sort()).toEqual([...second.product_handles].sort())
      expect([...three.keys()].sort()).toEqual(handles)
      expect(two.has("demo-cap")).toBe(false)
      for (const handle of handles) {
        const product = DEMO_PRODUCTS.find((p) => p.handle === handle)!
        const prices = product.variants
          .map((v) => v.price)
          .sort((a, b) => a - b)
        expect(one.get(handle)).toEqual(prices)
        expect(three.get(handle)).toEqual(prices)
        if (handle === "demo-mug") {
          expect(two.get(handle)).toEqual(
            prices.map((price) => store2PriceMinor(price) / 100)
          )
        }
      }
    })

    it("reads a complete invoice seller from the launch environment", () => {
      const env = {
        LEGAL_SELLER_NAME: "Launch BV",
        LEGAL_SELLER_STREET: "Straat 1",
        LEGAL_SELLER_POSTAL_CODE: "1000AA",
        LEGAL_SELLER_CITY: "Amsterdam",
        LEGAL_SELLER_VAT_ID: "NL000000000B01",
      } as NodeJS.ProcessEnv
      expect(sellerFromEnv(env)).toMatchObject({
        name: "Launch BV",
        vat_id: "NL000000000B01",
        complete: true,
      })
    })
  },
})
