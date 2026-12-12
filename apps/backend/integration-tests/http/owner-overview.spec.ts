import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { GOVERNANCE_MODULE } from "../../src/modules/governance"
import { seedDemo } from "../../src/scripts/seed-demo"

/**
 * AG-015-41: the owner overview is admin-user only, read only, answers per
 * store, and a tile whose read breaks is "unavailable" while the page and
 * the other tiles still answer.
 */
applyTestEnv()
jest.setTimeout(180 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const get = () => api.get("/admin/ac/overview", { ...ok, ...admin })

    beforeAll(async () => {
      container = getContainer()
      await seedDemo(container, { secondStore: true })
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "overview@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            { provider: "emailpass", entity_id: "overview@example.test" },
          ],
          app_metadata: { user_id: user.id },
        })
      const jwt = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      admin = { headers: { authorization: `Bearer ${jwt}` } }
    })

    it("requires admin authentication and rejects unknown query keys", async () => {
      expect((await api.get("/admin/ac/overview", ok)).status).toBe(401)
      expect(
        (await api.get("/admin/ac/overview?store_id=x", { ...ok, ...admin }))
          .status
      ).toBe(400)
    })

    it("answers one card per store profile with every tile ok on a fresh database", async () => {
      const r = await get()
      expect(r.status).toBe(200)
      const o = r.data.overview
      expect(o.stores).toHaveLength(1)
      for (const s of o.stores) {
        expect(s.sales).toMatchObject({
          state: "ok",
          value: {
            today: { orders: 0, revenue_minor: 0 },
            last_7_days: { orders: 0, revenue_minor: 0 },
            capped: false,
          },
        })
        expect(s.exceptions.value).toEqual({
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
        })
        expect(s.approvals).toEqual({ state: "ok", value: { pending: 0 } })
        expect(s.support.state).toBe("ok")
        expect(s.support.value.escalated_now).toBe(0)
      }
      expect(o.alerts).toEqual({
        state: "ok",
        value: { total: 0, by_severity: {} },
      })
      expect(o.pauses.value.global_paused).toBe(false)
    })

    it("shows an active pause", async () => {
      await container
        .resolve<any>(GOVERNANCE_MODULE)
        .setPause(
          { scope: "advertising", reason: "overview_test" },
          { type: "admin", id: "user_overview_test" }
        )
      const o = (await get()).data.overview
      expect(o.pauses.value.active).toEqual([
        { scope: "advertising", target: null },
      ])
    })

    it("a broken read is unavailable for that tile only; the page still answers 200", async () => {
      const gov = container.resolve<any>(GOVERNANCE_MODULE)
      const spy = jest
        .spyOn(gov, "listPauses")
        .mockRejectedValue(new Error("boom user@example.com"))
      try {
        const r = await get()
        expect(r.status).toBe(200)
        expect(r.data.overview.pauses).toEqual({
          state: "unavailable",
          reason: "read_failed",
        })
        expect(JSON.stringify(r.data)).not.toContain("boom")
        expect(r.data.overview.stores).toHaveLength(1)
        expect(r.data.overview.stores[0].exceptions.state).toBe("ok")
      } finally {
        spy.mockRestore()
      }
    })
  },
})
