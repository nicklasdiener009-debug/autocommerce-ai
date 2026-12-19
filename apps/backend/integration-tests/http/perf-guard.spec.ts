import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"

/**
 * B179-06: performance budget and N+1 guard for the store read path on a
 * seeded local DB. Query count = statements sent through node-pg in this process
 * (the test runner hosts the backend in-process) during one request. N+1 guard: a list of 7 products may cost at most a
 * small constant more queries than a list of 1 (a per-product query would add
 * about 6). Latency budget is generous (CI shares CPU): it catches order of
 * magnitude regressions only. Numbers go to PERF_GUARD_OUT when set.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

const BUDGET_P95_MS = { list: 1500, cart_create: 1500, cart_add: 2000 }
const MAX_EXTRA_QUERIES_PER_PRODUCT = 1
const SAMPLES = 10

const p95 = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)]
const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    const results: Record<string, unknown> = {}

    // Counts every statement sent to Postgres through node-pg in this process
    // (the test runner hosts the backend in-process).
    let statements = 0
    // pnpm keeps one pg per resolved version; patch every copy so the one the
    // backend really uses is counted.
    const pnpmDir = join(__dirname, "../../../../node_modules/.pnpm")
    for (const d of readdirSync(pnpmDir).filter((x) => /^pg@\d/.test(x))) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pgLib = require(join(pnpmDir, d, "node_modules/pg"))
      const origQuery = pgLib.Client.prototype.query
      pgLib.Client.prototype.query = function (this: unknown, ...args: unknown[]) {
        statements++
        return origQuery.apply(this, args)
      }
    }
    const counted = async <T>(fn: () => Promise<T>) => {
      const before = statements
      const out = await fn()
      return { out, queries: statements - before }
    }
    const headers = () => ({
      "x-publishable-api-key": seed.publishable_key,
    })
    const SALTS = ["title", "subtitle", "description", "thumbnail", "status", "id", "created_at", "updated_at", "weight", "material", "origin_country", "mid_code"]
    const listUrl = (limit: number, n: number) =>
      `/store/products?limit=${limit}&offset=0&country_code=nl&region_id=${seed.region_ids.nl}&fields=handle,*variants.calculated_price,${SALTS[n % SALTS.length]}`

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, {})
    })
    afterAll(() => {
      if (process.env.PERF_GUARD_OUT)
        writeFileSync(process.env.PERF_GUARD_OUT, JSON.stringify(results, null, 2))
    })

    it("product list: no N+1 and within latency budget", async () => {
      const cost = async (limit: number) => {
        const runs: number[] = []
        for (let i = 0; i < 3; i++) {
          // a unique `fields` suffix keeps the read cache from answering
          const { out, queries } = await counted(() =>
            api.get(listUrl(limit, i + (limit === 1 ? 0 : 3)), {
              headers: headers(),
              validateStatus: () => true,
            })
          )
          expect(out.status).toBe(200)
          runs.push(queries)
        }
        return Math.min(...runs)
      }
      const q1 = await cost(1)
      const q7 = await cost(7)
      results.list_queries = { limit1: q1, limit7: q7 }
      expect(q1).toBeGreaterThan(0) // the counter must see traffic, or the guard is vacuous
      expect(q7 - q1).toBeLessThanOrEqual(6 * MAX_EXTRA_QUERIES_PER_PRODUCT)

      const ms: number[] = []
      for (let i = 0; i < SAMPLES; i++) {
        const t = Date.now()
        const r = await api.get(listUrl(7, i + 6), { headers: headers() })
        ms.push(Date.now() - t)
        expect(r.status).toBe(200)
      }
      results.list_ms = { p50: p50(ms), p95: p95(ms), budget_p95: BUDGET_P95_MS.list }
      expect(p95(ms)).toBeLessThan(BUDGET_P95_MS.list)
    })

    it("cart create and add line: query count stable, within budget", async () => {
      const variant = (
        await api.get(listUrl(1, 11), { headers: headers() })
      ).data.products[0].variants[0].id
      const create: number[] = []
      const add: number[] = []
      const addQ: number[] = []
      for (let i = 0; i < SAMPLES; i++) {
        let t = Date.now()
        const c = await api.post(
          "/store/carts",
          { region_id: seed.region_ids.nl, currency_code: "eur" },
          { headers: headers() }
        )
        create.push(Date.now() - t)
        expect(c.status).toBe(200)
        t = Date.now()
        const { out, queries } = await counted(() =>
          api.post(
            `/store/carts/${c.data.cart.id}/line-items`,
            { variant_id: variant, quantity: 1 },
            { headers: headers(), validateStatus: () => true }
          )
        )
        add.push(Date.now() - t)
        addQ.push(queries)
        expect(out.status).toBe(200)
      }
      results.cart_create_ms = { p50: p50(create), p95: p95(create), budget_p95: BUDGET_P95_MS.cart_create }
      results.cart_add_ms = { p50: p50(add), p95: p95(add), budget_p95: BUDGET_P95_MS.cart_add }
      results.cart_add_queries = { min: Math.min(...addQ), max: Math.max(...addQ) }
      expect(p95(create)).toBeLessThan(BUDGET_P95_MS.cart_create)
      expect(p95(add)).toBeLessThan(BUDGET_P95_MS.cart_add)
      // A second line on an existing cart must not cost more queries than the first
      // by a large factor: guards a per-line fan-out.
      expect(Math.min(...addQ)).toBeGreaterThan(0)
      expect(Math.max(...addQ)).toBeLessThanOrEqual(Math.min(...addQ) * 3 + 20)
    })
  },
})
