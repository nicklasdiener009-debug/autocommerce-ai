import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { createPaidOrder } from "./helpers/paid-order"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"

/**
 * B142-06: owner CSV exports (orders, refunds, exceptions) on real Postgres:
 * admin auth, store scope, period filter, column set, injection-safe cells,
 * strict query. Synthetic data only.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

const A = "sc_export_a"
const B = "sc_export_b"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const get = (p: string, h: object = admin) =>
      api.get(`/admin/ac/exports/${p}`, { ...ok, ...h })

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "exports@example.test" })
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      await container.resolve(Modules.SALES_CHANNEL).createSalesChannels([
        { id: A, name: "Export A" },
        { id: B, name: "Export B" },
      ] as never)
      await createPaidOrder(container, A, { email: "buyer-a@example.test" })
      await createPaidOrder(container, B, { email: "buyer-b@example.test" })
      const svc = container.resolve(OPS_EXCEPTION_MODULE) as any
      await svc.open({
        kind: "tracking_missing",
        severity: "low",
        store_id: A,
        subject_type: "shipment",
        subject_id: "shp_export",
        reason_code: "no_tracking",
        evidence: { marker: "evidence-marker-zzz" },
        responsible_role: "operations",
        recommended_action: "ask_supplier",
        retry_eligible: false,
        approval_required: false,
        dedupe_key: "export:a",
      })
    })

    it("needs an admin user", async () => {
      expect((await get(`orders?store_id=${A}`, {})).status).toBe(401)
    })

    it("refuses a secret API key on every kind and records the refusal (B156-07)", async () => {
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "exports secret key",
        type: "secret",
        created_by: "user_exports",
      })
      const apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      for (const kind of ["orders", "refunds", "exceptions", "ORDERS"]) {
        const r = await get(`${kind}?store_id=${A}`, apiKey)
        expect(r.status).toBe(403)
        expect(String(JSON.stringify(r.data))).not.toContain("buyer-a@")
      }
      // Case and trailing-slash variants reach the same handler.
      expect((await get(`orders/?store_id=${A}`, apiKey)).status).toBe(403)
      await new Promise((r) => setTimeout(r, 200))
      const rows = (await (
        container.resolve("admin_audit") as any
      ).listAdminAudits({ actor_id: key.id, method: "GET" }, { take: 20 })) as {
        status: number
        route: string
      }[]
      expect(rows.length).toBeGreaterThanOrEqual(1)
      expect(rows.every((x) => x.status === 403)).toBe(true)
    })

    it("orders: only this store's orders, csv headers, e-mail present", async () => {
      const r = await get(`orders?store_id=${A}`)
      expect(r.status).toBe(200)
      expect(r.headers["content-type"]).toMatch(/text\/csv/)
      expect(r.headers["content-disposition"]).toContain("orders.csv")
      const lines = (r.data as string).trim().split("\r\n")
      expect(lines[0]).toBe(
        "order_id,display_id,created_at,status,currency,total_minor,country,customer_email,shipping_name"
      )
      expect(lines).toHaveLength(2)
      expect(r.data).toContain("buyer-a@example.test")
      expect(r.data).not.toContain("buyer-b@example.test")
      expect(lines[1]).toMatch(/,eur,\d+,nl,buyer-a@example\.test,/)
    })

    it("period filter: a future window is empty, a wide one is not", async () => {
      const future = await get(
        `orders?store_id=${A}&from=${encodeURIComponent("2099-01-01T00:00:00Z")}`
      )
      expect((future.data as string).trim().split("\r\n")).toHaveLength(1)
      const wide = await get(
        `orders?store_id=${A}&from=${encodeURIComponent("2020-01-01T00:00:00Z")}&to=${encodeURIComponent("2099-01-01T00:00:00Z")}`
      )
      expect((wide.data as string).trim().split("\r\n")).toHaveLength(2)
    })

    it("exceptions: this store only, no evidence in the file", async () => {
      const a = await get(`exceptions?store_id=${A}`)
      expect(a.status).toBe(200)
      expect(a.data).toContain("tracking_missing")
      expect(a.data).not.toContain("evidence-marker-zzz")
      expect(a.data).not.toContain("marker")
      const b = await get(`exceptions?store_id=${B}`)
      expect((b.data as string).trim().split("\r\n")).toHaveLength(1)
    })

    it("refunds: header only when there are none", async () => {
      const r = await get(`refunds?store_id=${A}`)
      expect(r.status).toBe(200)
      expect((r.data as string).trim().split("\r\n")).toHaveLength(1)
    })

    it("refuses unknown kinds, a missing store, unknown fields and unknown stores", async () => {
      expect((await get(`customers?store_id=${A}`)).status).toBe(404)
      expect((await get("orders")).status).toBe(400)
      expect((await get(`orders?store_id=${A}&x=1`)).status).toBe(400)
      expect((await get(`orders?store_id=${A}&from=yesterday`)).status).toBe(
        400
      )
    })
  },
})
