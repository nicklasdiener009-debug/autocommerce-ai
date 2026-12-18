import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv } from "../helpers"

/**
 * B156-07: the public probes say up/down only; /health/deep (migration state,
 * Stripe configuration) answers only a probe holding HEALTH_DEEP_TOKEN, and
 * every path variant Express routes to it is refused the same way.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const TOKEN = "probe-" + "q".repeat(40)

medusaIntegrationTestRunner({
  testSuite: ({ api }) => {
    const ok = { validateStatus: () => true }
    const saved = process.env.HEALTH_DEEP_TOKEN
    beforeAll(() => {
      process.env.HEALTH_DEEP_TOKEN = TOKEN
    })
    afterAll(() => {
      if (saved === undefined) delete process.env.HEALTH_DEEP_TOKEN
      else process.env.HEALTH_DEEP_TOKEN = saved
    })

    it("public /health is minimal: no Stripe, migration or check names", async () => {
      const r = await api.get("/health", ok)
      expect(r.status).toBe(200)
      const body = JSON.stringify(r.data)
      expect(body).not.toMatch(/stripe|migration|postgres|redis/i)
      expect(body.length).toBeLessThan(20)
    })

    it.each([
      "/health/deep",
      "/health/deep/",
      "/HEALTH/DEEP",
      "/Health/Deep?x=1",
    ])("%s without the token: 404, no state", async (p) => {
      for (const headers of [
        {},
        { "x-ac-health-token": "wrong" },
        { "x-ac-health-token": TOKEN.slice(0, -1) },
        { authorization: `Bearer ${TOKEN}` },
      ]) {
        const r = await api.get(p, { ...ok, headers })
        expect(r.status).toBe(404)
        expect(JSON.stringify(r.data)).not.toMatch(/stripe|migration/i)
      }
    })

    it("with the token (any path variant): the checks, never a key value", async () => {
      for (const p of ["/health/deep", "/HEALTH/deep/"]) {
        const r = await api.get(p, {
          ...ok,
          headers: { "x-ac-health-token": TOKEN },
        })
        expect([200, 503]).toContain(r.status)
        expect(Object.keys(r.data.checks).sort()).toEqual(
          ["migrations", "postgres", "redis", "stripe_config"].sort()
        )
        expect(r.headers["cache-control"]).toBe("no-store")
        expect(JSON.stringify(r.data)).not.toMatch(/sk_(test|live)_/)
      }
    })

    it("token unset: off for everyone", async () => {
      delete process.env.HEALTH_DEEP_TOKEN
      const r = await api.get("/health/deep", {
        ...ok,
        headers: { "x-ac-health-token": TOKEN },
      })
      process.env.HEALTH_DEEP_TOKEN = TOKEN
      expect(r.status).toBe(404)
    })
  },
})
