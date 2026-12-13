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
 * products and prices, and a second run creates nothing. B143-04: the second
 * run is also checked against the database itself: every table holds exactly
 * the same number of rows (both stores), not only the seed's own counters.
 */

/** Tables a run may legitimately touch without seeding anything. */
const NOT_SEED_DATA = new Set([
  "workflow_execution",
  "mikro_orm_migrations",
  "link_module_migrations",
  "script_migrations",
])

applyTestEnv()
jest.setTimeout(180 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let first: SeedResult
    let second: SeedResult
    let rowsAfterFirst: Record<string, number>
    let rowsAfterSecond: Record<string, number>

    const rowCounts = async (): Promise<Record<string, number>> => {
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const tables = await pg.raw(
        `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
      )
      const out: Record<string, number> = {}
      for (const { table_name } of tables.rows) {
        if (NOT_SEED_DATA.has(table_name)) continue
        const r = await pg.raw(`select count(*)::int as n from "${table_name}"`)
        out[table_name] = r.rows[0].n
      }
      return out
    }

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
      rowsAfterFirst = await rowCounts()
      second = await seedDemo(container, { secondStore: true })
      rowsAfterSecond = await rowCounts()
    })

    it("B143-04: a second run changes no row count in any table", () => {
      expect(Object.keys(rowsAfterFirst).length).toBeGreaterThan(20)
      // the first run really seeded both stores
      for (const t of [
        "product",
        "product_variant",
        "price",
        "sales_channel",
        "api_key",
        "region",
      ])
        expect({ [t]: rowsAfterFirst[t] > 0 }).toEqual({ [t]: true })
      expect(rowsAfterFirst.sales_channel).toBeGreaterThanOrEqual(2)
      const changed = Object.keys(rowsAfterSecond).filter(
        (t) => rowsAfterSecond[t] !== rowsAfterFirst[t]
      )
      expect(
        changed.map(
          (t) => `${t}: ${rowsAfterFirst[t]} -> ${rowsAfterSecond[t]}`
        )
      ).toEqual([])
      expect(second.sales_channel_id).toBe(first.sales_channel_id)
      expect(second.publishable_key).toBe(first.publishable_key)
      expect(second.store2!.sales_channel_id).toBe(
        first.store2!.sales_channel_id
      )
      expect(second.region_ids).toEqual(first.region_ids)
    })

    it("creates the second store once, with its own channel and key", () => {
      expect(first.created.store2).toBe(1)
      expect(first.store2!.publishable_key).not.toBe(first.publishable_key)
      expect(first.store2!.sales_channel_id).not.toBe(first.sales_channel_id)
      expect(second.created).toEqual({})
      expect(second.store2!.publishable_key).toBe(first.store2!.publishable_key)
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
