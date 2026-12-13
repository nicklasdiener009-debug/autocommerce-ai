import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/medusa/core-flows"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { storeSetup } from "../../src/modules/store-launch/setup"
import { normalizeReturnBase } from "../../src/modules/stripe-checkout/return-url"
import { sellerFromEnv } from "../../src/lib/invoicing/seller"

/**
 * Third-store onboarding rehearsal (B150-01): a third store through the same
 * StoreSetup path as POST /admin/ac/stores. Per-store storefront origin and
 * catalogue resolve by the store's own channel and key; seller and mail
 * sender have no per-store setting, so the one launch seller serves all.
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

    const handles = async (key: string, region: string) => {
      const res = await api.get(
        `/store/products?limit=50&region_id=${region}&country_code=nl&fields=handle`,
        {
          validateStatus: () => true,
          headers: { "x-publishable-api-key": key },
        }
      )
      expect(res.status).toBe(200)
      return res.data.products.map((p: any) => p.handle).sort()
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
      const profiles = container.resolve<any>("store_launch")
      const all = await profiles.listStores()
      expect(all).toHaveLength(2)
      expect(new Set(all.map((p: any) => p.sales_channel_id)).size).toBe(2)
      expect(new Set(all.map((p: any) => p.publishable_key_id)).size).toBe(2)
      const t = await profiles.findStoreByChannel(third.sales_channel_id)
      expect(normalizeReturnBase(t.storefront_url)).toBe(THIRD_URL)
      const s2 = await profiles.findStoreByChannel(
        seed.store2!.sales_channel_id
      )
      expect(normalizeReturnBase(s2.storefront_url)).not.toBe(THIRD_URL)
    })

    it("a handle resolves only in the stores that sell it", async () => {
      const nl = seed.region_ids.nl
      expect(await handles(third.key, nl)).toEqual([])
      await linkProductsToSalesChannelWorkflow(container).run({
        input: {
          id: third.sales_channel_id,
          add: [
            (
              await container
                .resolve(Modules.PRODUCT)
                .listProducts({ handle: "demo-mug" })
            )[0].id,
          ],
        },
      })
      expect(await handles(third.key, nl)).toEqual(["demo-mug"])
      // linking for the third store did not leak into store 2's catalogue
      expect(await handles(seed.store2!.publishable_key, nl)).toEqual(
        [...seed.store2!.product_handles].sort()
      )
    })

    it("legal seller and mail sender stay the one launch seller for every store", () => {
      const env = {
        LEGAL_SELLER_NAME: "Launch BV",
        LEGAL_SELLER_STREET: "Straat 1",
        LEGAL_SELLER_POSTAL_CODE: "1000AA",
        LEGAL_SELLER_CITY: "Amsterdam",
        LEGAL_SELLER_VAT_ID: "NL000000000B01",
      } as NodeJS.ProcessEnv
      // sellerFromEnv takes no store: the third store cannot get another one
      expect(sellerFromEnv.length).toBeLessThanOrEqual(1)
      expect(sellerFromEnv(env).name).toBe("Launch BV")
      expect(sellerFromEnv(env).complete).toBe(true)
    })
  },
})
