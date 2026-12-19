import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo } from "../../src/scripts/seed-demo"
import { DEMO_PRODUCTS } from "../../src/scripts/demo-catalogue"
import { PRODUCT_RESEARCH_MODULE } from "../../src/modules/product-research"

/**
 * Product finder (admin read of research candidates) on the synthetic demo
 * supplier: the seed gives real, scored candidates and the route lists them.
 * Synthetic data only; nothing is published, priced or approved.
 */

applyTestEnv()
process.env.RESEARCH_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const URL = "/admin/ac/research/finder"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }

    beforeAll(async () => {
      container = getContainer()
      await seedDemo(container, { syntheticSupplier: true })
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "finder@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            { provider: "emailpass", entity_id: "finder@example.test" },
          ],
          app_metadata: { user_id: user.id },
        })
      const token = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      admin = { headers: { authorization: `Bearer ${token}` } }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "finder test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    it("is 401 without admin auth and 403 for an API key", async () => {
      const none = await api.get(URL, { validateStatus: () => true })
      expect(none.status).toBe(401)
      const k = await api.get(URL, { ...apiKey, validateStatus: () => true })
      expect(k.status).toBe(403)
    })

    it("lists the seeded candidates with score, cost, price and margin", async () => {
      const res = await api.get(URL, admin)
      expect(res.status).toBe(200)
      const rows = res.data.rows as any[]
      expect(rows.length).toBe(DEMO_PRODUCTS.length)
      const scored = rows.filter((r) => r.status !== "disqualified")
      expect(scored.length).toBe(DEMO_PRODUCTS.length - 1)
      for (const r of scored) {
        expect(r.score.total).toBeGreaterThan(0)
        expect(r.cost_minor).not.toBeNull()
        expect(r.price_minor).not.toBeNull()
        expect(typeof r.margin_bp).toBe("number")
      }
      // 60 %, 30 % and 10 % margins exist (the last is below the 20 % floor)
      const margins = new Set(rows.map((r) => r.margin_bp))
      expect(margins.has(6000)).toBe(true)
      expect([...margins].some((m) => m !== null && m <= 2000)).toBe(true)
      // titles shown, and the seeded scores differ
      expect(rows.every((r) => typeof r.title === "string")).toBe(true)
      expect(new Set(scored.map((r) => r.score.total)).size).toBeGreaterThan(3)
      // best score first
      const totals = rows.map((r) => r.score?.total ?? -1)
      expect(totals).toEqual([...totals].sort((a, b) => b - a))
      // one product is disqualified for low supplier quality
      const dq = rows.find((r) => r.status === "disqualified")
      expect(dq.score.disqualifiers).toContain("quality_below_threshold")
    })

    it("a second seed run creates no second candidate", async () => {
      await seedDemo(container, { syntheticSupplier: true })
      const res = await api.get(URL, admin)
      expect(res.data.rows.length).toBe(DEMO_PRODUCTS.length)
      const store = container.resolve(PRODUCT_RESEARCH_MODULE) as any
      expect(
        (await store.listResearchCandidates({}, { take: null })).length
      ).toBe(DEMO_PRODUCTS.length)
    })
  },
})
