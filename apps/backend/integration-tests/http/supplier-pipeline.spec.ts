import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { runImport } from "../../src/modules/catalogue-import/lib/run"
import { SUPPLIER_SYNC_MODULE } from "../../src/modules/supplier-sync"
import {
  ConnectorError,
  type CanonicalProduct,
  type CatalogueSync,
} from "../../src/lib/supplier/contract"
import {
  SUPPLIER_PIPELINE_PORTS,
  unwiredPorts,
  type SupplierPipelinePorts,
} from "../../src/lib/supplier/orchestrator/ports"
import { containerDeps } from "../../src/lib/supplier/orchestrator/run"
import {
  cleanupAbandoned,
  schedulerTick,
} from "../../src/lib/supplier/orchestrator/schedule"
import { syncLockKey } from "../../src/lib/supplier/orchestrator/lock"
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
 * End-to-end supplier pipeline (supplier-pipeline.md section 15, owner E):
 * real Postgres, Redis locking, the supplier_sync module, the admin routes,
 * the scheduler and the real catalogue importer. Synthetic supplier only.
 *
 * Until the B/C/D PRs are merged, the registry, connector, mapper, stock and
 * cost services are the fakes of `__tests__/fakes.ts`, and the catalogue
 * mapping is a minimal test adapter onto `runImport` (C owns the real one).
 * Wiring the real implementations replaces `ports` below only.
 */

applyTestEnv()
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.CATALOGUE_IMPORT_RATE_LIMIT = "1000"
jest.setTimeout(180 * 1000)

const SUP = "acme-e2e"
const BASE = "/admin/ac/suppliers"

/** Minimal canonical → autocommerce.catalogue.v1 adapter (draft, test price). */
function testCatalogue(container: () => MedusaContainer): CatalogueSync {
  return {
    async applyProducts(supplierId, products: CanonicalProduct[], opts) {
      const feed = {
        format: "autocommerce.catalogue.v1",
        source: { id: supplierId, name: "Synthetic e2e supplier" },
        products: products.map((p) => ({
          external_id: p.external_product_id,
          status: "draft",
          images: ["/demo/mug.svg"],
          content: {
            "de-DE": {
              title: p.content["de-DE"]!.title,
              description: "Synthetischer Lieferantenartikel (Test).",
            },
          },
          options: [
            {
              title: { "de-DE": "Variante", "nl-NL": "Variant" },
              values: p.variants.map((v) => ({
                "de-DE": v.external_variant_id,
                "nl-NL": v.external_variant_id,
              })),
            },
          ],
          variants: p.variants.map((v) => ({
            external_id: v.external_variant_id,
            sku: v.sku,
            title: {
              "de-DE": v.external_variant_id,
              "nl-NL": v.external_variant_id,
            },
            options: { Variante: v.external_variant_id },
            prices: [{ currency: "eur", amount: "9.95" }],
            stock: 0,
          })),
        })),
      }
      const report = await runImport(container(), {
        content: JSON.stringify(feed),
        format: "json",
        apply: opts.apply,
        confirm_updates: opts.confirm_updates,
      })
      return {
        catalogue_import_run_id: report.id,
        status: report.status,
        counts: report.counts,
        quarantine: [],
      }
    },
  }
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const registry = new FakeRegistry(
      supplierConfig({
        id: SUP,
        schedule: { stock: { every_minutes: 15 } },
        capabilities: {
          ...supplierConfig().capabilities,
          product_updates: false,
        },
      })
    )
    const connector = new FakeConnector({})
    const stock = new FakeStock()
    const cost = new FakeCost()
    const holder: { ports: SupplierPipelinePorts } = { ports: unwiredPorts() }

    const post = (path: string, body: unknown) =>
      api.post(`${BASE}${path}`, body, { ...ok, ...admin })
    const get = (path: string) => api.get(`${BASE}${path}`, { ...ok, ...admin })
    /**
     * POST /sync answers 202 with the run id and runs in the background
     * (security review L3). Errors (409, 503, gates) answer at once. On 202
     * this polls the run report until the run is no longer `running`.
     */
    async function sync(body: Record<string, unknown>) {
      const r = await post(`/${SUP}/sync`, body)
      if (r.status !== 202) return r
      expect(r.data.run.status).toBe("running")
      expect(r.data.report).toBe(`${BASE}/runs/${r.data.run.id}`)
      for (let i = 0; i < 300; i++) {
        const report = await get(`/runs/${r.data.run.id}`)
        if (report.data.run?.status !== "running") return report
        await new Promise((res) => setTimeout(res, 50))
      }
      throw new Error("run did not finish")
    }

    async function productsOf(source: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "external_id", "status", "title", "variants.sku"],
        filters: { external_id: { $like: `${source}:%` } },
      })
      return data as any[]
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      // A Proxy so each test can swap the wired parts.
      container.register(
        SUPPLIER_PIPELINE_PORTS,
        asValue(
          new Proxy({} as SupplierPipelinePorts, {
            get: (_t, k) => (holder.ports as any)[k],
          })
        )
      )
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "supplier-admin@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            { provider: "emailpass", entity_id: "supplier-admin@example.test" },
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

    it("answers 503 while the pipeline is not wired, and writes nothing", async () => {
      holder.ports = unwiredPorts()
      const r = await sync({ kind: "stock_only" })
      expect(r.status).toBe(503)
      expect(r.data.code).toBe("pipeline_not_wired")
      expect((await get(`/${SUP}/runs`)).data.runs).toEqual([])
    })

    describe("wired with the synthetic supplier", () => {
      beforeAll(() => {
        holder.ports = unwiredPorts({
          registry: registry as any,
          connectorFor: () => connector as any,
          mapperFor: () => fakeMapper,
          connectorContext: fakeConnectorContext(),
          catalogue: testCatalogue(() => container),
          stock: stock as any,
          cost: cost as any,
          links: {
            listLinks: async () => [],
            getLink: async () => null,
            listMatchCandidates: async () => [],
            decideMatchCandidate: async () => null,
          },
        })
      })

      it("supplier feed → connector → canonical → catalogue import → Medusa products (draft), run report stored; repeat is a no-op; seed untouched", async () => {
        const seedBefore = (
          await container
            .resolve(Modules.PRODUCT)
            .listProducts({}, { take: null })
        ).length
        connector.feeds.catalogue = {
          pages: [
            [
              rec(1, { id: "P1", title: "Erster Artikel" }),
              rec(2, { id: "P2" }),
            ],
            [
              rec(3, { id: "P3" }),
              rec(4, { id: "BAD", bad: "missing_base_locale" }),
            ],
          ],
        }
        const r1 = await sync({ kind: "full_import" })
        expect(r1.status).toBe(200)
        const run = r1.data.run
        expect(run).toMatchObject({
          domain: "catalogue",
          kind: "full_import",
          trigger: "manual",
          status: "partial",
        })
        // 1 of 4 quarantined = 25 % ≥ 20 % → partial, with the record in the report.
        expect(run.counts).toMatchObject({
          fetched: 4,
          valid: 3,
          quarantined: 1,
          applied: 3,
          failed: 0,
        })
        expect(run.quarantine[0]).toMatchObject({
          external_record_id: "BAD",
          errors: [{ code: "missing_base_locale" }],
        })
        expect(run.catalogue_import_run_id).toMatch(/^cimp_/)
        const prods = await productsOf(SUP)
        expect(prods.map((p) => p.external_id).sort()).toEqual([
          `${SUP}:P1`,
          `${SUP}:P2`,
          `${SUP}:P3`,
        ])
        expect(prods.every((p) => p.status === "draft")).toBe(true)

        const stored = await get(`/runs/${run.id}`)
        expect(stored.status).toBe(200)
        expect(stored.data.run).toMatchObject({
          id: run.id,
          status: "partial",
          source_meta: { pages: 2 },
        })

        connector.feeds.catalogue.pages[1].pop()
        const r2 = await sync({ kind: "full_import" })
        expect(r2.data.run).toMatchObject({
          status: "succeeded",
          counts: { applied: 0, unchanged: 3 },
        })
        const after = (
          await container
            .resolve(Modules.PRODUCT)
            .listProducts({}, { take: null })
        ).length
        expect(after).toBe(seedBefore + 3)
        const seeded = await container
          .resolve(Modules.PRODUCT)
          .listProducts({ handle: seed.product_handles }, { take: null })
        expect(
          seeded.every((p: any) => !p.external_id?.startsWith(`${SUP}:`))
        ).toBe(true)
      })

      it("stock-only run updates stock; an out-of-order (older) update is stale and not applied", async () => {
        // Each test starts from a fresh database (test runner), so import first.
        connector.feeds.catalogue = {
          pages: [[rec(1, { id: "P1", title: "Erster Artikel" })]],
        }
        expect(
          (await sync({ kind: "full_import" })).data.run.counts.applied
        ).toBe(1)
        connector.feeds.stock = {
          pages: [[rec(1, { id: "P1-V", qty: 7, at: "2026-11-27T10:00:00Z" })]],
        }
        const r1 = await sync({ kind: "stock_only" })
        expect(r1.data.run).toMatchObject({
          status: "succeeded",
          counts: { applied: 1 },
        })
        connector.feeds.stock = {
          pages: [[rec(1, { id: "P1-V", qty: 2, at: "2026-11-27T09:00:00Z" })]],
        }
        const r2 = await sync({ kind: "stock_only" })
        expect(r2.data.run.counts).toMatchObject({ applied: 0, stale: 1 })
        expect(stock.levels.get("P1-V")!.qty).toBe(7)
        // The catalogue was not touched by the stock run.
        expect(
          (await productsOf(SUP)).find((p) => p.external_id === `${SUP}:P1`)
            .title
        ).toBe("Erster Artikel")
      })

      it("a concurrent run of the same supplier and domain gets 409 sync_in_progress", async () => {
        const locking = container.resolve(Modules.LOCKING) as any
        const key = syncLockKey(SUP, "stock")
        await locking.acquire(key, { ownerId: "other-process", expire: 30 })
        try {
          const r = await sync({ kind: "stock_only" })
          expect(r.status).toBe(409)
          expect(r.data.code).toBe("sync_in_progress")
          // Another domain is not blocked.
          connector.feeds.cost = {
            pages: [[rec(1, { id: "P1-V", cost: 450 })]],
          }
          expect((await sync({ kind: "price_only" })).data.run.status).toBe(
            "succeeded"
          )
        } finally {
          await locking.release(key, { ownerId: "other-process" })
        }
      })

      it("an interrupted stock run is partial; recovery refetches the whole feed and completes it", async () => {
        connector.feeds.stock = {
          pages: [
            [rec(1, { id: "P2-V", qty: 1, at: "2026-11-27T11:00:00Z" })],
            [rec(2, { id: "P3-V", qty: 4, at: "2026-11-27T11:00:00Z" })],
          ],
          failAt: {
            at: 1,
            error: new ConnectorError("unavailable", "outage", { status: 503 }),
          },
        }
        const r1 = await sync({ kind: "stock_only" })
        expect(r1.data.run).toMatchObject({
          status: "partial",
          error_summary: { unavailable: 1 },
        })
        connector.feeds.stock.failAt = undefined
        connector.calls = []
        // The run row is final a moment before its lock is released.
        let r2 = await sync({ kind: "recovery", domain: "stock" })
        for (let i = 0; i < 40 && r2.data?.code === "sync_in_progress"; i++) {
          await new Promise((res) => setTimeout(res, 50))
          r2 = await sync({ kind: "recovery", domain: "stock" })
        }
        expect(r2.data.run).toMatchObject({
          kind: "recovery",
          effective_kind: "stock_only",
          status: "succeeded",
          attempt: 2,
          recovers_run_id: r1.data.run.id,
        })
        // A stock run applies once after all pages (IR-W2-130 H1) and
        // stores no mid-run checkpoint: recovery refetches from the start.
        expect(connector.calls.map((c) => c.cursor)).toEqual([undefined, "1"])
        expect(stock.levels.get("P3-V")!.qty).toBe(4)

        // Metrics come from these stored runs and events.
        const m = (await get(`/${SUP}/metrics`)).data.metrics
        expect(m).toMatchObject({
          runs: 2,
          success_rate: 0.5,
          partial_rate: 0.5,
          unavailable: 1,
          timeouts: 0,
        })
        expect(m.feed_freshness_minutes.stock).toBe(0)
      })

      it("a crashed run (row left running, lock lost) is marked abandoned", async () => {
        const svc = container.resolve(SUPPLIER_SYNC_MODULE) as any
        const row = await svc.createSupplierSyncRuns({
          supplier_id: SUP,
          domain: "cost",
          kind: "price_only",
          effective_kind: "price_only",
          trigger: "scheduled",
          status: "running",
          started_at: new Date(Date.now() - 10 * 60000),
          attempt: 1,
          counts: {},
          error_summary: {},
          source_meta: {},
          quarantine: [],
        })
        const cleaned = await cleanupAbandoned(containerDeps(container))
        expect(cleaned.map((r) => r.id)).toContain(row.id)
        const [after] = await svc.listSupplierSyncRuns({ id: row.id })
        expect(after.status).toBe("failed")
        expect(after.error_summary).toMatchObject({ abandoned: 1 })
      })

      it("a paused supplier is not scheduled and only validates manually; reactivation schedules it again", async () => {
        expect(
          (await post(`/${SUP}/status`, { status: "paused" })).data.supplier
            .status
        ).toBe("paused")
        expect((await sync({ kind: "stock_only" })).data.code).toBe(
          "supplier_paused"
        )
        connector.feeds.stock = {
          pages: [[rec(1, { id: "P1-V", qty: 8, at: "2026-11-27T12:00:00Z" })]],
        }
        const v = await sync({ kind: "validation_only", domain: "stock" })
        expect(v.data.run).toMatchObject({
          status: "succeeded",
          counts: { valid: 1, applied: 0 },
        })
        expect(stock.levels.get("P1-V")!.qty).toBe(7)

        const deps = containerDeps(container)
        expect((await schedulerTick(deps)).started).toEqual([])

        await post(`/${SUP}/status`, { status: "active" })
        // Make the stock schedule due (last attempt older than 15 minutes).
        registry.suppliers.get(SUP)!.last_attempted_sync_at = {}
        const svc = container.resolve(SUPPLIER_SYNC_MODULE) as any
        const runs = await svc.listSupplierSyncRuns(
          { supplier_id: SUP, domain: "stock" },
          { take: null }
        )
        await svc.updateSupplierSyncRuns(
          runs.map((r: any) => ({
            id: r.id,
            started_at: new Date(Date.now() - 60 * 60000),
          }))
        )
        const tick = await schedulerTick(deps)
        expect(tick.started).toEqual([
          expect.objectContaining({
            supplier_id: SUP,
            domain: "stock",
            status: "succeeded",
          }),
        ])
        expect(stock.levels.get("P1-V")!.qty).toBe(8)
      })
    })
  },
})
