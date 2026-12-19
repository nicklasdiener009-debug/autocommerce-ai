import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { GOVERNANCE_MODULE } from "../../src/modules/governance"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"
import { SUPPORT_MODULE } from "../../src/modules/support"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import { createPaidOrder } from "./helpers/paid-order"
import { seedDemo } from "../../src/scripts/seed-demo"
import { containerOverviewPorts } from "../../src/lib/overview/medusa"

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
      const configured = o.stores.filter((s: any) => s.configured)
      expect(configured).toHaveLength(1)
      for (const s of configured) {
        expect(s.sales).toMatchObject({
          state: "ok",
          value: {
            today: { orders: 0, captured_minor: 0 },
            last_7_days: { orders: 0, captured_minor: 0 },
            capped: false,
          },
        })
        expect(s.exceptions.value).toEqual({
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
        })
        expect(s.approvals).toEqual({
          state: "ok",
          value: { pending: 0, capped: false },
        })
        expect(s.support.state).toBe("ok")
        expect(s.support.value.escalated_now).toBe(0)
      }
      expect(o.alerts).toEqual({
        state: "ok",
        value: { total: 0, by_severity: {} },
      })
      expect(o.pauses.value.global_paused).toBe(false)
    })

    it("counts real data under the keys the modules use (H1): exception, support case, captured order", async () => {
      const [store] = await container
        .resolve<any>(STORE_LAUNCH_MODULE)
        .listStores()
      const channel = store.sales_channel_id
      await container.resolve<any>(OPS_EXCEPTION_MODULE).open({
        kind: "tracking_missing",
        severity: "high",
        store_id: channel,
        subject_type: "shipment",
        subject_id: "shp_ov",
        dedupe_key: "overview:1",
        reason_code: "no_tracking",
        evidence: {},
        responsible_role: "operations",
        recommended_action: "ask_supplier",
        retry_eligible: false,
        approval_required: false,
      })
      await container
        .resolve<any>(SUPPORT_MODULE)
        .createCase(
          channel,
          { language: "nl", channel: "email", body: "Waar is mijn pakket?" },
          { type: "admin", id: "overview_spec" }
        )
      await createPaidOrder(container, channel, { capture: 50 })
      const s = (await get()).data.overview.stores[0]
      expect(s.exceptions.value).toMatchObject({ high: 1, critical: 0 })
      expect(s.support.value).toMatchObject({
        cases_7d: 1,
        auto_handled_7d: 1,
        escalated_now: 0,
      })
      expect(s.sales.value.today).toMatchObject({
        orders: 1,
        captured_minor: 5000,
        unreadable_orders: 0,
      })
      expect(s.sales.value.last_7_days.captured_minor).toBe(5000)
    })

    it("B124-05: the order count read gives Medusa's exact count for the store and window", async () => {
      const [store] = await container
        .resolve<any>(STORE_LAUNCH_MODULE)
        .listStores()
      const channel = store.sales_channel_id
      await createPaidOrder(container, channel, { capture: 10 })
      await createPaidOrder(container, channel, { capture: 20 })
      const ports = containerOverviewPorts(container)
      const s = {
        id: store.id,
        sales_channel_id: channel,
        market: store.market,
        currency: store.currency,
      }
      const now = new Date(Date.now() + 60_000)
      expect(
        await ports.orderCount!(s, new Date(Date.now() - 3_600_000), now)
      ).toBe(2)
      // Another channel and a window before the orders count 0.
      expect(
        await ports.orderCount!(
          { ...s, sales_channel_id: "sc_none" },
          new Date(0),
          now
        )
      ).toBe(0)
      expect(
        await ports.orderCount!(
          s,
          new Date(0),
          new Date(Date.now() - 3_600_000)
        )
      ).toBe(0)
    })

    it("lists a sales channel without a store profile as unconfigured (L4), no crash", async () => {
      const ch = await container
        .resolve<any>(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Overview L4 Channel" }])
      const r = await get()
      expect(r.status).toBe(200)
      const row = r.data.overview.stores.find(
        (s: any) => s.store_id === (Array.isArray(ch) ? ch[0] : ch).id
      )
      expect(row).toMatchObject({ market: "unconfigured", configured: false })
      expect(row.supplier_stock).toEqual({
        state: "unavailable",
        reason: "store_unconfigured",
      })
      expect(row.exceptions.state).toBe("ok")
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
        const cfg = r.data.overview.stores.filter((s: any) => s.configured)
        expect(cfg).toHaveLength(1)
        expect(cfg[0].exceptions.state).toBe("ok")
      } finally {
        spy.mockRestore()
      }
    })
  },
})
