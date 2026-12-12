import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { applyTestEnv } from "../helpers"
import {
  seedDemo,
  store2PriceMinor,
  STORE2_HANDLES,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { DEMO_PRODUCTS } from "../../src/scripts/demo-catalogue"

/**
 * Catalogue read cache (AG-015-46) against the real stack: a cached read for
 * one store never answers another store's request, credentialed reads are
 * never cached, and unpublishing a product clears the cache.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult

    const QUERY =
      "limit=50&country_code=nl&fields=handle,*variants.calculated_price"

    const list = async (key: string, extra: Record<string, string> = {}) => {
      const res = await api.get(
        `/store/products?${QUERY}&region_id=${seed.region_ids.nl}`,
        {
          validateStatus: () => true,
          headers: { "x-publishable-api-key": key, ...extra },
        }
      )
      expect(res.status).toBe(200)
      const prices = new Map<string, number[]>(
        res.data.products.map((p: any) => [
          p.handle,
          p.variants
            .map((v: any) => v.calculated_price.calculated_amount as number)
            .sort((x: number, y: number) => x - y),
        ])
      )
      return { prices, cache: res.headers["x-ac-cache"], res }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, { secondStore: true })
    })

    it("caches per store and never answers store B with store A's data", async () => {
      const keyA = seed.publishable_key
      const keyB = seed.store2!.publishable_key

      const a1 = await list(keyA)
      expect(a1.cache).toBe("miss")
      expect(a1.res.headers["cache-control"]).toMatch(
        /^public, max-age=0, s-maxage=\d+/
      )
      const a2 = await list(keyA)
      expect(a2.cache).toBe("hit")
      expect([...a2.prices]).toEqual([...a1.prices])

      // Same URL, other store: computed fresh, only its own products and prices.
      const b1 = await list(keyB)
      expect(b1.cache).toBe("miss")
      expect([...b1.prices.keys()].sort()).toEqual([...STORE2_HANDLES].sort())
      for (const handle of STORE2_HANDLES) {
        const def = DEMO_PRODUCTS.find((p) => p.handle === handle)!
        expect(a2.prices.get(handle)).toEqual(
          def.variants.map((v) => v.price).sort((x, y) => x - y)
        )
        expect(b1.prices.get(handle)).toEqual(
          def.variants
            .map((v) => store2PriceMinor(v.price) / 100)
            .sort((x, y) => x - y)
        )
      }
      const b2 = await list(keyB)
      expect(b2.cache).toBe("hit")
      expect([...b2.prices]).toEqual([...b1.prices])
      const a3 = await list(keyA)
      expect(a3.cache).toBe("hit")
      expect(a3.prices.size).toBeGreaterThan(b2.prices.size)
    })

    it("an unknown publishable key is refused and nothing leaks", async () => {
      const res = await api.get(
        `/store/products?${QUERY}&region_id=${seed.region_ids.nl}`,
        {
          validateStatus: () => true,
          headers: { "x-publishable-api-key": "pk_" + "0".repeat(40) },
        }
      )
      expect(res.status).not.toBe(200)
      expect(res.data.products).toBeUndefined()
    })

    it("never caches a request that carries a cookie", async () => {
      const r1 = await list(seed.publishable_key, { cookie: "foo=bar" })
      const r2 = await list(seed.publishable_key, { cookie: "foo=bar" })
      expect(r1.cache).toBe("bypass")
      expect(r2.cache).toBe("bypass")
      expect(r2.res.headers["cache-control"]).toBe("private, no-store")
    })

    it("unpublishing a product clears the cache", async () => {
      const keyB = seed.store2!.publishable_key
      await list(keyB)
      expect((await list(keyB)).cache).toBe("hit")
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id"],
        filters: { handle: STORE2_HANDLES[0] },
      })
      await updateProductsWorkflow(container).run({
        input: { selector: { id: data[0].id }, update: { status: "draft" } },
      })
      // The event is delivered asynchronously.
      let after = await list(keyB)
      for (let i = 0; i < 30 && after.prices.has(STORE2_HANDLES[0]); i++) {
        await new Promise((r) => setTimeout(r, 100))
        after = await list(keyB)
      }
      expect(after.prices.has(STORE2_HANDLES[0])).toBe(false)
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: data[0].id },
          update: { status: "published" },
        },
      })
    })
  },
})
