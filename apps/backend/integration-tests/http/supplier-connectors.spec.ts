import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { SupplierTestServer } from "../fixtures/supplier-server"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import type SupplierModuleService from "../../src/modules/supplier/service"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import {
  connectorFor,
  createConnectorContext,
  createRecordMapper,
  defaultNormalisingHooks,
} from "../../src/lib/supplier/connectors"
import type { CanonicalProduct } from "../../src/lib/supplier/contract"

/**
 * Supplier registry (real Postgres) and connector path against the controlled
 * supplier server (AG-004-03). Synthetic supplier "acme-test" only.
 */

applyTestEnv()
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
jest.setTimeout(180 * 1000)

function createInput(id: string, baseUrl = "https://api.acme.example.test") {
  const {
    status,
    health,
    last_attempted_sync_at,
    last_successful_sync_at,
    ...input
  } = acmeTestSupplier(baseUrl)
  ;(void status, health, last_attempted_sync_at, last_successful_sync_at)
  // Secret refs are bound to the supplier ID (SUPPLIER_<ID>__<NAME>, AG8-32).
  const ref = `SUPPLIER_${id.toUpperCase().replace(/-/g, "_")}__API_KEY`
  process.env[ref] = "zqw9"
  return {
    ...input,
    id,
    auth: {
      method: "api_key_header" as const,
      header: "X-Api-Key",
      secret_ref: ref,
    },
  }
}

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    let container: MedusaContainer
    let registry: SupplierModuleService
    const server = new SupplierTestServer()
    let base: string

    beforeAll(async () => {
      container = getContainer()
      registry = container.resolve(SUPPLIER_MODULE)
      base = await server.start()
    })
    afterAll(() => server.stop())

    describe("registry", () => {
      it("creates, reads, lists and updates a supplier; ids are unique", async () => {
        const created = await registry.createSupplier(createInput("reg-a"))
        expect(created).toMatchObject({
          id: "reg-a",
          status: "configured",
          health: "unknown",
        })
        expect(created.created_at).toBeDefined()
        await expect(
          registry.createSupplier(createInput("reg-a"))
        ).rejects.toMatchObject({ code: "already_exists" })
        await expect(
          registry.createSupplier({ ...createInput("reg-b"), secret: "x" })
        ).rejects.toMatchObject({ code: "invalid" })

        const updated = await registry.updateSupplier("reg-a", {
          name: "Acme renamed",
          rate_limit: { requests_per_minute: 30, max_concurrent: 1 },
        })
        expect(updated.name).toBe("Acme renamed")
        const read = await registry.getSupplier("reg-a")
        expect(read).toMatchObject({
          name: "Acme renamed",
          rate_limit: { requests_per_minute: 30, max_concurrent: 1 },
          status: "configured",
        })
        await expect(
          registry.updateSupplier("reg-a", { status: "active" })
        ).rejects.toMatchObject({ code: "invalid" })
        await expect(registry.getSupplier("missing")).rejects.toMatchObject({
          code: "not_found",
        })
        await expect(
          registry.updateSupplier("missing", { name: "x" })
        ).rejects.toMatchObject({ code: "not_found" })
      })

      it("applies status transitions and filters by status", async () => {
        await registry.createSupplier(createInput("reg-status"))
        await expect(
          registry.setStatus("reg-status", "paused")
        ).rejects.toMatchObject({ code: "invalid_transition" })
        expect((await registry.setStatus("reg-status", "active")).status).toBe(
          "active"
        )
        expect(
          (await registry.setStatus("reg-status", "failing", "orchestrator"))
            .status
        ).toBe("failing")
        expect((await registry.getSupplier("reg-status")).status).toBe(
          "failing"
        )
        const failing = await registry.listSuppliers({ status: ["failing"] })
        expect(failing.map((s) => s.id)).toContain("reg-status")
        expect(
          (await registry.listSuppliers({ status: "configured" })).map(
            (s) => s.id
          )
        ).not.toContain("reg-status")
        await expect(
          registry.listSuppliers({ status: "nope" as any })
        ).rejects.toMatchObject({ code: "invalid" })
      })

      it("records concurrent sync attempts of different domains without losing either", async () => {
        await registry.createSupplier(createInput("reg-sync"))
        await Promise.all([
          registry.recordSyncAttempt("reg-sync", "stock", {
            attempted_at: "2026-11-28T10:00:00Z",
            succeeded: true,
            health: "healthy",
          }),
          registry.recordSyncAttempt("reg-sync", "cost", {
            attempted_at: "2026-11-28T10:00:01Z",
            succeeded: false,
            health: "degraded",
          }),
          registry.recordSyncAttempt("reg-sync", "catalogue", {
            attempted_at: "2026-11-28T10:00:02Z",
            succeeded: true,
            health: "healthy",
          }),
        ])
        const s = await registry.getSupplier("reg-sync")
        expect(Object.keys(s.last_attempted_sync_at).sort()).toEqual([
          "catalogue",
          "cost",
          "stock",
        ])
        expect(Object.keys(s.last_successful_sync_at).sort()).toEqual([
          "catalogue",
          "stock",
        ])
      })

      it("reports secret refs as names and booleans only", async () => {
        const s = await registry.createSupplier(createInput("reg-secret"))
        const status = await registry.secretStatus(s)
        expect(status).toEqual({ SUPPLIER_REG_SECRET__API_KEY: true })
        expect(JSON.stringify(s) + JSON.stringify(status)).not.toContain("zqw9")
      })
    })

    describe("connector path", () => {
      it("registry config → REST connector → canonical candidates for the whole catalogue", async () => {
        server.requireHeader = { name: "X-Api-Key", value: "zqw9" }
        await registry.createSupplier(createInput("acme-int", base))
        const supplier = await registry.setStatus("acme-int", "active")
        const ctx = createConnectorContext({
          supplier,
          run_id: "ssrun_int",
          logger: { info() {}, warn() {} },
        })
        const connector = connectorFor(supplier)
        expect((await connector.validateConnection(ctx)).ok).toBe(true)
        const mapper = createRecordMapper(
          defaultNormalisingHooks({ CATALOGUE_IMAGE_HOSTS: "img.example.test" })
        )
        const products: CanonicalProduct[] = []
        let cursor: string | undefined
        do {
          const page = await connector.fetchProducts!(ctx, cursor)
          for (const raw of page.items) {
            const r = mapper.product(raw, {
              supplier,
              run_id: ctx.run_id,
              observed_at: "2026-11-28T10:00:00.000Z",
            })
            expect(r.ok).toBe(true)
            if (r.ok) products.push(r.value)
          }
          cursor = page.next_cursor
        } while (cursor)
        expect(products.map((p) => p.external_product_id)).toEqual([
          "ACME-P1",
          "ACME-P2",
          "ACME-P3",
          "ACME-P4",
          "ACME-P5",
        ])
        expect(
          products.every(
            (p) => p.supplier_id === "acme-int" && p.variants.length === 2
          )
        ).toBe(true)
        expect(server.requests.every((r) => r.authPresent)).toBe(true)
      })
    })
  },
})
