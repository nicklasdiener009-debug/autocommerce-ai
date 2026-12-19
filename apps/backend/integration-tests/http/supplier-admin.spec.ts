import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { asValue } from "@medusajs/framework/awilix"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import {
  SUPPLIER_PIPELINE_PORTS,
  unwiredPorts,
} from "../../src/lib/supplier/orchestrator/ports"
import {
  FakeConnector,
  FakeCost,
  FakeRegistry,
  FakeStock,
  fakeConnectorContext,
  fakeMapper,
  rec,
  supplierConfig,
} from "../../src/lib/supplier/orchestrator/__tests__/fakes"

/**
 * Supplier admin API (supplier-pipeline.md section 13): admin auth only,
 * nothing under /store, strict bodies, no secret values in any response,
 * static routes not shadowed by `:id`, shared rate limit. Synthetic data and
 * B/C/D fakes until their PRs are merged.
 */

applyTestEnv()
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
// A test-only value: it must never appear in any response.
const SECRET_VALUE = "test-only-supplier-token-value"
process.env.SUPPLIER_ADMIN_TEST_TOKEN = SECRET_VALUE
jest.setTimeout(180 * 1000)

const BASE = "/admin/ac/suppliers"
const HOLD = {
  id: "sshold_1",
  supplier_id: "acme-admin",
  type: "stock_mass_zero" as const,
  status: "open" as const,
  resolution: null,
  run_id: "ssrun_1",
  previously_in_stock: 20,
  would_zero: 20,
  threshold_bp: 8000,
  min_skus: 10,
  acknowledged_at: null,
  acknowledged_by: null,
  closed_run_id: null,
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let userId = ""
    const ok = { validateStatus: () => true }
    const registry = new FakeRegistry(
      supplierConfig({
        id: "acme-admin",
        auth: { method: "bearer", secret_ref: "SUPPLIER_ADMIN_TEST_TOKEN" },
      })
    )
    const connector = new FakeConnector({
      stock: { pages: [[rec(1, { id: "V1", qty: 3, at: "t1" })]] },
    })
    const decided: string[] = []
    const ports = unwiredPorts({
      registry: registry as any,
      connectorFor: () => connector as any,
      mapperFor: () => fakeMapper,
      connectorContext: fakeConnectorContext(SECRET_VALUE),
      stock: new FakeStock() as any,
      cost: new FakeCost() as any,
      links: {
        listLinks: async () => [],
        getLink: async (id) =>
          id === "link_1"
            ? {
                id,
                supplier_id: "acme-admin",
                external_product_id: "P1",
                product_id: null,
                variants: [],
                provenance: {},
              }
            : null,
        listMatchCandidates: async () => [
          {
            id: "smc_1",
            kind: "same_gtin",
            link_ids: ["link_1", "link_2"],
            status: "proposed",
          },
        ],
        decideMatchCandidate: async (id, d, by) => {
          decided.push(`${id}:${d}:${by.actor_id}`)
          return id === "smc_1"
            ? {
                id,
                kind: "same_gtin",
                link_ids: ["link_1", "link_2"],
                status: d,
              }
            : null
        },
      },
      offers: {
        listOffers: async () => [],
        costHistorySummary: async () => ({}),
        listPriceAlerts: async () => [
          {
            id: "spa_1",
            supplier_id: "acme-admin",
            external_variant_id: "V1",
            type: "cost_change_over_threshold",
            status: "open",
          },
        ],
        acknowledgePriceAlert: async (id, d, actor) => {
          decided.push(`${id}:${d}:${actor}`)
          return id === "spa_1"
            ? {
                id,
                supplier_id: "acme-admin",
                external_variant_id: "V1",
                type: "cost_change_over_threshold",
                status: "acknowledged",
              }
            : null
        },
        listStockHolds: async () => [HOLD],
        acknowledgeStockHold: async (id, actor) => {
          decided.push(`${id}:acknowledge:${actor}`)
          return id === "sshold_1"
            ? {
                ...HOLD,
                status: "acknowledged",
                acknowledged_by: actor,
                acknowledged_at: "2026-12-12T23:59:00.000Z",
              }
            : null
        },
      },
      content: { contentOf: async () => new Map() },
    })

    const get = (p: string) => api.get(`${BASE}${p}`, { ...ok, ...admin })
    const post = (p: string, b: unknown) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...admin })
    /** Starts a sync (202) and waits for its report. */
    async function syncDone(p: string, b: unknown) {
      const r = await post(p, b)
      expect(r.status).toBe(202)
      for (let i = 0; i < 300; i++) {
        const report = await get(`/runs/${r.data.run.id}`)
        if (report.data.run?.status !== "running") return report
        await new Promise((res) => setTimeout(res, 50))
      }
      throw new Error("run did not finish")
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      container.register(SUPPLIER_PIPELINE_PORTS, asValue(ports))
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "supplier-routes@example.test" })
      userId = user.id
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            {
              provider: "emailpass",
              entity_id: "supplier-routes@example.test",
            },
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
    })

    const ROUTES: [string, string][] = [
      ["get", ""],
      ["post", ""],
      ["get", "/acme-admin"],
      ["post", "/acme-admin"],
      ["post", "/acme-admin/status"],
      ["post", "/acme-admin/validate"],
      ["post", "/acme-admin/sync"],
      ["get", "/acme-admin/runs"],
      ["get", "/acme-admin/metrics"],
      ["get", "/runs/ssrun_x"],
      ["get", "/quality"],
      ["get", "/products/link_1"],
      ["get", "/price-alerts"],
      ["post", "/price-alerts/spa_1"],
      ["get", "/stock-holds"],
      ["post", "/stock-holds/sshold_1"],
      ["get", "/match-candidates"],
      ["post", "/match-candidates/smc_1"],
      ["get", "/research-export"],
    ]

    it("answers 401 on every route without admin auth or with a publishable key; nothing under /store", async () => {
      for (const [m, p] of ROUTES) {
        const anon =
          m === "get"
            ? await api.get(`${BASE}${p}`, ok)
            : await api.post(`${BASE}${p}`, {}, ok)
        expect([p, anon.status]).toEqual([p, 401])
        const pk = {
          ...ok,
          headers: { "x-publishable-api-key": seed.publishable_key },
        }
        const withKey =
          m === "get"
            ? await api.get(`${BASE}${p}`, pk)
            : await api.post(`${BASE}${p}`, {}, pk)
        expect([p, withKey.status]).toEqual([p, 401])
      }
      const pk = {
        ...ok,
        headers: { "x-publishable-api-key": seed.publishable_key },
      }
      expect((await api.get("/store/ac/suppliers", pk)).status).toBe(404)
      expect(
        (
          await api.post(
            "/store/ac/suppliers/acme-admin/sync",
            { kind: "stock_only" },
            pk
          )
        ).status
      ).toBe(404)
      expect(connector.calls).toHaveLength(0)
    })

    it("lists, reads, creates and edits suppliers with secret names and set-flags only, never values", async () => {
      const list = await get("")
      expect(list.status).toBe(200)
      expect(list.data.suppliers[0]).toMatchObject({
        id: "acme-admin",
        auth: { method: "bearer", secret_ref: "SUPPLIER_ADMIN_TEST_TOKEN" },
        secrets: { SUPPLIER_ADMIN_TEST_TOKEN: true },
      })
      const created = await post("", {
        id: "acme-two",
        name: "Second synthetic supplier",
        status: "configured",
      })
      expect(created.status).toBe(201)
      expect(
        (await get("?status=configured")).data.suppliers.map((s: any) => s.id)
      ).toEqual(["acme-two"])
      expect(
        (await post("/acme-two", { name: "Renamed" })).data.supplier.name
      ).toBe("Renamed")
      expect((await get("/acme-two")).data.supplier.name).toBe("Renamed")
      expect((await get("/no-such-supplier")).status).toBe(404)
      expect((await get("/Bad_Id")).status).toBe(404)
      expect((await post("/no-such-supplier", { name: "x" })).status).toBe(404)
      const runs = await syncDone("/acme-admin/sync", { kind: "stock_only" })
      expect(runs.status).toBe(200)
      for (const [m, p] of ROUTES.filter(([, p]) => !p.includes("sync"))) {
        const r = m === "get" ? await get(p) : await post(p, {})
        expect(JSON.stringify(r.data ?? "")).not.toContain(SECRET_VALUE)
      }
    })

    it("validates bodies strictly", async () => {
      const bad: [string, unknown][] = [
        ["/acme-admin/status", { status: "failing" }],
        ["/acme-admin/status", { status: "paused", extra: 1 }],
        ["/acme-admin/sync", { kind: "delete_everything" }],
        ["/acme-admin/sync", { kind: "stock_only", publish: true }],
        ["/price-alerts/spa_1", { decision: "maybe" }],
        ["/stock-holds/sshold_1", { decision: "accept" }],
        ["/stock-holds/sshold_1", { decision: "acknowledge", apply: true }],
        ["/match-candidates/smc_1", { decision: "merge" }],
        ["", []],
      ]
      for (const [p, b] of bad) {
        const r = await post(p, b)
        expect([p, r.status, r.data.code]).toEqual([p, 400, "invalid_request"])
      }
      expect((await get("/quality?supplier_id=../x")).status).toBe(400)
      expect((await get("/price-alerts?status=all")).status).toBe(400)
      expect((await get("/stock-holds?status=all")).status).toBe(400)
      expect((await get("/match-candidates?status=merged")).status).toBe(400)
      expect((await get("/research-export?supplier_id=..")).status).toBe(400)
    })

    it("serves the static routes (not shadowed by :id) and records review decisions only", async () => {
      const sync = await syncDone("/acme-admin/sync", { kind: "stock_only" })
      const runId = sync.data.run.id
      expect((await get(`/runs/${runId}`)).data.run).toMatchObject({
        id: runId,
        status: "succeeded",
      })
      expect((await get("/runs/ssrun_missing")).status).toBe(404)
      expect((await get("/runs/not-a-run")).status).toBe(404)
      expect((await get("/acme-admin/runs")).data.runs[0]).toMatchObject({
        id: runId,
        quarantine_stored: 0,
      })
      expect((await get("/acme-admin/metrics")).data.metrics).toMatchObject({
        runs: 1,
        success_rate: 1,
      })
      expect((await get("/quality")).data).toEqual({ scores: [] })
      expect((await get("/products/link_1")).data).toMatchObject({
        link: { id: "link_1" },
        quality: null,
      })
      expect((await get("/products/link_404")).status).toBe(404)
      expect((await get("/price-alerts?status=open")).data.alerts).toHaveLength(
        1
      )
      expect(
        (await post("/price-alerts/spa_1", { decision: "accept" })).data.alert
          .status
      ).toBe("acknowledged")
      expect(
        (await post("/price-alerts/spa_404", { decision: "reject" })).status
      ).toBe(404)
      // B130-08: held stock feeds are listed and acknowledged, nothing more.
      expect((await get("/stock-holds?status=open")).data.holds).toEqual([HOLD])
      expect(
        (await post("/stock-holds/sshold_1", { decision: "acknowledge" })).data
          .hold.status
      ).toBe("acknowledged")
      expect(
        (await post("/stock-holds/sshold_404", { decision: "acknowledge" }))
          .status
      ).toBe(404)
      expect((await get("/match-candidates")).data.candidates).toHaveLength(1)
      expect(
        (await post("/match-candidates/smc_1", { decision: "different" })).data
          .candidate.status
      ).toBe("different")
      expect(decided).toEqual([
        `spa_1:accept:${userId}`,
        `spa_404:reject:${userId}`,
        `sshold_1:acknowledge:${userId}`,
        `sshold_404:acknowledge:${userId}`,
        `smc_1:different:${userId}`,
      ])
      const exp = await get("/research-export?supplier_id=acme-admin")
      expect(exp.data).toMatchObject({
        format: "autocommerce.supplier-research.v1",
        suppliers: ["acme-admin"],
        items: [],
      })
      expect((await post("/acme-admin/validate", {})).data.check).toMatchObject(
        { ok: true }
      )
      expect(
        (await post("/acme-admin/status", { status: "disabled" })).data.supplier
          .status
      ).toBe("disabled")
      expect(
        (await post("/acme-admin/sync", { kind: "stock_only" })).data.code
      ).toBe("supplier_not_runnable")
      await post("/acme-admin/status", { status: "active" })
    })

    it("lets only admin users decide price alerts and match candidates (403 for secret API keys)", async () => {
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "supplier-routes-test",
        type: "secret",
        created_by: userId,
      })
      const basic = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      // The key is a valid admin credential: reads succeed.
      expect(
        (await api.get(`${BASE}/price-alerts`, { ...ok, ...basic })).status
      ).toBe(200)
      const before = decided.length
      for (const [p, b] of [
        ["/price-alerts/spa_1", { decision: "accept" }],
        ["/stock-holds/sshold_1", { decision: "acknowledge" }],
        ["/match-candidates/smc_1", { decision: "different" }],
      ] as const) {
        const r = await api.post(`${BASE}${p}`, b, { ...ok, ...basic })
        expect([p, r.status, r.data.code]).toEqual([p, 403, "forbidden"])
      }
      expect(decided.length).toBe(before)
    })

    it("answers 429 over the shared supplier_admin_ip limit", async () => {
      const previous = process.env.SUPPLIER_ADMIN_RATE_LIMIT
      process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1"
      try {
        const statuses: number[] = []
        for (let i = 0; i < 3; i++) statuses.push((await get("")).status)
        expect(statuses[statuses.length - 1]).toBe(429)
        expect(
          (await post("/acme-admin/sync", { kind: "stock_only" })).status
        ).toBe(429)
      } finally {
        process.env.SUPPLIER_ADMIN_RATE_LIMIT = previous
      }
    })
  },
})
