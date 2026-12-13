import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { applyTestEnv } from "../helpers"
import {
  seedDemo,
  store2PriceMinor,
  STORE2_HANDLES,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { DEMO_PRODUCTS } from "../../src/scripts/demo-catalogue"

/**
 * Two-store demo seed (AG-015-22): each store's publishable key sees its own
 * products and prices, and a second run creates nothing.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let first: SeedResult
    let second: SeedResult

    const list = async (key: string, region: string) => {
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
          // Variant order in the response is not specified: compare sorted.
          p.variants
            .map((v: any) => v.calculated_price.calculated_amount)
            .sort((a: number, b: number) => a - b),
        ])
      )
    }

    beforeAll(async () => {
      container = getContainer()
      first = await seedDemo(container, { secondStore: true })
      second = await seedDemo(container, { secondStore: true })
    })

    it("creates the second store once, with its own channel and key", () => {
      expect(first.created.store2).toBe(1)
      expect(first.store2!.publishable_key).not.toBe(first.publishable_key)
      expect(first.store2!.sales_channel_id).not.toBe(first.sales_channel_id)
      expect(second.created).toEqual({})
      expect(second.store2!.publishable_key).toBe(first.store2!.publishable_key)
    })

    it("B137-05: a second run leaves no duplicate rows (counted in the database, not only the seed's counter)", async () => {
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const dupes = async (sql: string) =>
        (await pg.raw(sql)).rows.map((r: any) => r.k)
      // Each natural key the seed matches on appears once.
      expect(
        await dupes(
          `select handle as k from product where deleted_at is null group by handle having count(*) > 1`
        )
      ).toEqual([])
      expect(
        await dupes(
          `select name as k from sales_channel where deleted_at is null group by name having count(*) > 1`
        )
      ).toEqual([])
      expect(
        await dupes(
          `select title as k from api_key where deleted_at is null and revoked_at is null group by title having count(*) > 1`
        )
      ).toEqual([])
      expect(
        await dupes(
          `select name as k from region where deleted_at is null group by name having count(*) > 1`
        )
      ).toEqual([])
      expect(
        await dupes(
          `select name as k from store where deleted_at is null group by name having count(*) > 1`
        )
      ).toEqual([])
      expect(
        await dupes(
          `select reference_id || '|' || locale_code as k from translation where deleted_at is null group by reference_id, locale_code having count(*) > 1`
        )
      ).toEqual([])
      expect(
        await dupes(
          `select sku as k from product_variant where deleted_at is null and sku is not null group by sku having count(*) > 1`
        )
      ).toEqual([])
      // A third run still creates nothing.
      const third = await seedDemo(container, { secondStore: true })
      expect(third.created).toEqual({})
      expect(third.store2!.store_id).toBe(first.store2!.store_id)
    })

    it("each store's key returns its own products and prices", async () => {
      const nl = first.region_ids.nl
      const one = await list(first.publishable_key, nl)
      const two = await list(first.store2!.publishable_key, nl)
      expect([...two.keys()].sort()).toEqual([...STORE2_HANDLES].sort())
      expect(one.size).toBeGreaterThan(two.size)
      for (const handle of STORE2_HANDLES) {
        const def = DEMO_PRODUCTS.find((p) => p.handle === handle)!
        expect(one.get(handle)).toEqual(
          def.variants.map((v) => v.price).sort((a, b) => a - b)
        )
        expect(two.get(handle)).toEqual(
          def.variants
            .map((v) => store2PriceMinor(v.price) / 100)
            .sort((a, b) => a - b)
        )
      }
    })
  },
})
