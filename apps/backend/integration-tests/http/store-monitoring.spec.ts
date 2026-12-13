import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  batchPriceListPricesWorkflow,
  createProductCategoriesWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { SupplierTestServer, acmeCatalogue } from "../fixtures/supplier-server"
import { translateOptionTitles } from "../fixtures/option-titles"
import { seedDemo } from "../../src/scripts/seed-demo"
import lifecycleBackfill from "../../src/scripts/lifecycle-backfill"
import researchGenerate from "../../src/scripts/research-generate"
import researchScore from "../../src/scripts/research-score"
import { runSync } from "../../src/lib/supplier/orchestrator/run"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import { containerValidationDeps } from "../../src/lib/validation/run/medusa"
import {
  addAttestation,
  addCostInput,
  readEligibility,
  runValidation,
} from "../../src/lib/validation/run/run"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import { storeSetup } from "../../src/modules/store-launch/setup"
import type { StoreProfile } from "../../src/lib/launch/types"

/**
 * Store monitoring report (PROMPT-007 AG-007-08, product-lifecycle.md section
 * 7.2 "Monitoring"). Runs without wave 3 task G: the published state is
 * built here with Medusa workflows directly. One product from the supplier
 * pipeline, validated for two NL stores A and B, each with its own store
 * price, linked to both channels and published. The runner restores the
 * database after every test to this state.
 */

applyTestEnv()
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
process.env.SUPPLIER_ACME_MONITORING__API_KEY = "fixture-only-secret"
jest.setTimeout(240 * 1000)

/** Not shared: another spec's app can stop before it releases its Redis lock. */
const SUPPLIER_ID = "acme-monitoring"
const ADMIN = { actor_type: "admin" as const, actor_id: "user_test" }
const PATH = "/admin/ac/monitoring"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let basic: { headers: Record<string, string> }
    let link_id = ""
    let product_id = ""
    let variant_ids: string[] = []
    let a: StoreProfile
    let b: StoreProfile
    const server = new SupplierTestServer()
    const ok = { validateStatus: () => true }

    const deps = () => containerValidationDeps(container)
    const sync = async (
      kind: "full_import" | "stock_only" | "price_only",
      domain: "catalogue" | "stock" | "cost"
    ) => {
      const r = await runSync(container, {
        supplier_id: SUPPLIER_ID,
        kind,
        domain,
        trigger: "manual",
      })
      expect([kind, r.status]).toEqual([kind, "succeeded"])
    }

    /** Row count of every table: a read-only route changes none. */
    async function rowCounts(): Promise<Record<string, number>> {
      const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      const { rows } = await pg.raw(
        `select table_name from information_schema.tables
         where table_schema = 'public' and table_type = 'BASE TABLE'
         order by table_name`
      )
      const out: Record<string, number> = {}
      for (const { table_name } of rows) {
        const [{ n }] = (
          await pg.raw(`select count(*)::int as n from "${table_name}"`)
        ).rows
        out[table_name] = n
      }
      return out
    }

    const report = async (query = "", auth = admin) => {
      const res = await api.get(`${PATH}${query}`, { ...ok, ...auth })
      expect(res.status).toBe(200)
      return res.data
    }

    beforeAll(async () => {
      container = getContainer()
      const seed = await seedDemo(container)
      await createProductCategoriesWorkflow(container).run({
        input: {
          product_categories: [
            { name: "Test", handle: "test-category", is_active: true },
          ],
        },
      })
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "store-monitoring@example.test" })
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
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "store-monitoring-test",
        type: "secret",
        created_by: user.id,
      })
      basic = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }

      await server.start()
      server.requireHeader = { name: "X-Api-Key", value: "fixture-only-secret" }
      server.products = acmeCatalogue(1).map((p) => ({
        ...p,
        updated_at: new Date(Date.now() - 60_000).toISOString(),
        description_nl: "Synthetisch testproduct nummer 1.",
      }))
      const {
        status: _s,
        health: _h,
        last_attempted_sync_at: _a,
        last_successful_sync_at: _l,
        ...config
      } = acmeTestSupplier(server.baseUrl, { categories: ["test-category"] })
      void [_s, _h, _a, _l]
      const registry = container.resolve(SUPPLIER_MODULE) as any
      await registry.createSupplier({
        ...config,
        id: SUPPLIER_ID,
        auth: {
          ...config.auth,
          secret_ref: "SUPPLIER_ACME_MONITORING__API_KEY",
        },
        mapping: {
          ...config.mapping,
          fields: {
            ...config.mapping.fields,
            "description.nl-NL": "description_nl",
          },
        },
      })
      await registry.setStatus(SUPPLIER_ID, "active")
      await sync("full_import", "catalogue")
      await sync("stock_only", "stock")
      await sync("price_only", "cost")

      const link = (
        await (
          container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
        ).findProductLinks(SUPPLIER_ID, ["ACME-P1"])
      ).get("ACME-P1")
      link_id = link.id
      product_id = link.product_id
      variant_ids = link.variants.map((v: any) => v.variant_id).sort()
      await translateOptionTitles(container, [product_id])
      await updateProductVariantsWorkflow(container).run({
        input: {
          product_variants: variant_ids.map((id) => ({
            id,
            prices: [{ currency_code: "eur", amount: 39.95 }],
          })),
        },
      })
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: product_id },
          update: {
            thumbnail: "/demo/mug.svg",
            images: [{ url: "/demo/mug.svg" }],
          },
        },
      })

      // Two stores, each with its own price for every variant (section 7.2).
      for (const name of ["Monitoring A", "Monitoring B"]) {
        const { store } = await storeSetup(container).createStore({
          name,
          market: "nl",
          locales: ["nl-NL"],
          storefront_url: `https://${name.slice(-1).toLowerCase()}.monitoring.example.test`,
          stock_location_id: seed.stock_location_id,
        })
        await storeSetup(container).setStorePrices(
          store.id,
          variant_ids.map((variant_id) => ({
            variant_id,
            amount: 3995,
            currency: "eur",
          }))
        )
        if (name.endsWith("A")) a = store
        else b = store
      }

      // Published in both stores, built with Medusa workflows (no task G).
      for (const store of [a, b])
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: store.sales_channel_id, add: [product_id] },
        })
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: product_id },
          update: { status: ProductStatus.PUBLISHED },
        },
      })

      // A passing validation run per store, as in validation-expiry.spec.ts.
      process.env.CATALOGUE_IMAGE_HOSTS = ""
      await lifecycleBackfill({ container, args: [] } as any)
      await researchGenerate({ container, args: [] } as any)
      await researchScore({ container, args: [] } as any)
      for (const market of ["nl", "de"] as const)
        for (const [id, kind, value] of [
          [null, "payment_fee_bp", "200"],
          [null, "payment_fee_fixed_minor", "25"],
          [link_id, "shipping_cost_minor", "495"],
        ] as const)
          await addCostInput(
            deps(),
            { link_id: id, market, kind, value },
            user.id
          )
      const { hash } = (await readEligibility(deps(), link_id)).catalogue
      for (const kind of ["safety", "legal", "ip", "claims"] as const)
        await addAttestation(
          deps(),
          {
            link_id,
            kind,
            decision: "confirmed",
            reason_code: "evidence_reviewed",
            catalogue_hash: hash,
          },
          user.id
        )
      for (const store of [a, b]) {
        const r = await runValidation(deps(), link_id, ADMIN, store.id)
        expect(r.run.effective_status).toMatch(/^passed/)
      }
    })
    afterAll(() => server.stop())

    it("reports nothing for a product that is live and in order", async () => {
      const body = await report()
      expect(body).toMatchObject({
        rules_version: "monitoring-v1",
        count: 0,
        findings: [],
      })
      expect(Date.parse(body.generated_at)).not.toBeNaN()
    })

    it("reports a deleted store price as store_price_missing (high) for that store only, and writes nothing", async () => {
      const pricing = container.resolve(Modules.PRICING)
      const rows = await pricing.listPrices(
        { price_list_id: [a.price_list_id] } as any,
        { take: null } as any
      )
      expect(rows).toHaveLength(variant_ids.length)
      await batchPriceListPricesWorkflow(container).run({
        input: {
          data: {
            id: a.price_list_id,
            create: [],
            update: [],
            delete: rows.map((r: any) => r.id),
          },
        },
      })

      const before = await rowCounts()
      const body = await report()
      const missing = body.findings.filter(
        (f: any) => f.code === "store_price_missing"
      )
      expect(missing).toEqual([
        {
          code: "store_price_missing",
          severity: "high",
          store_id: a.id,
          product_id,
          link_id: null,
          variant_ids,
          markets: ["nl"],
          reasons: ["store_price_missing"],
        },
      ])
      // A's run held the old price, so it no longer holds either.
      // The run reads as `run_expired` once the validation expiry check has
      // marked it (it runs asynchronously), else as `prices_changed`.
      const aFindings = body.findings.filter((f: any) => f.store_id === a.id)
      expect(aFindings.map((f: any) => f.code)).toEqual([
        "store_price_missing",
        "validation_expired",
      ])
      expect(aFindings[0].reasons).toEqual(["store_price_missing"])
      expect(["prices_changed", "run_expired"]).toContainEqual(
        aFindings[1].reasons[0]
      )
      expect(aFindings[1].reasons).toHaveLength(1)
      // Store B is untouched: nothing at all to report there.
      expect(body.findings.filter((f: any) => f.store_id === b.id)).toEqual([])

      // Filters, and a secret API key reads the same report.
      expect((await report(`?store_id=${b.id}`)).findings).toEqual([])
      const high = await report("?severity=high", basic)
      expect(high.findings).toEqual(missing)
      const onlyA = await report(`?store_id=${a.id}`, basic)
      expect(onlyA.findings).toEqual(body.findings)

      // Read only: no row anywhere changed.
      expect(await rowCounts()).toEqual(before)
      // Prices and publication are as they were: nothing was repaired.
      expect(
        await pricing.listPrices(
          { price_list_id: [a.price_list_id] } as any,
          { take: null } as any
        )
      ).toHaveLength(0)
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "product",
          fields: ["status", "sales_channels.id"],
          filters: { id: product_id },
        })
      expect((data[0] as any).status).toBe("published")
      expect(
        ((data[0] as any).sales_channels as any[]).map((c) => c.id).sort()
      ).toEqual([a.sales_channel_id, b.sales_channel_id].sort())
    })

    it("reports store_misconfigured when the store's key also opens another channel (S-04)", async () => {
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: a.publishable_key_id, add: [b.sales_channel_id] },
      })
      const body = await report()
      expect(
        body.findings
          .filter((f: any) => f.code === "store_misconfigured")
          .map((f: any) => [f.store_id, f.severity, f.reasons])
      ).toEqual([[a.id, "high", ["publishable_key_other_channel"]]])
    })

    it("reports nothing for a product that is published in no store", async () => {
      for (const store of [a, b])
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: store.sales_channel_id, remove: [product_id] },
        })
      // Even with its store prices gone, an unlinked product is not live.
      const pricing = container.resolve(Modules.PRICING)
      const rows = await pricing.listPrices(
        { price_list_id: [a.price_list_id] } as any,
        { take: null } as any
      )
      await batchPriceListPricesWorkflow(container).run({
        input: {
          data: {
            id: a.price_list_id,
            create: [],
            update: [],
            delete: rows.map((r: any) => r.id),
          },
        },
      })
      expect((await report()).findings).toEqual([])
    })

    it("refuses unknown query fields, unknown stores and unauthenticated calls", async () => {
      for (const q of ["?foo=1", "?severity=low", "?store_id=a%20b"]) {
        const res = await api.get(`${PATH}${q}`, { ...ok, ...admin })
        expect([q, res.status, res.data.code]).toEqual([
          q,
          400,
          "invalid_request",
        ])
      }
      const unknown = await api.get(`${PATH}?store_id=acstore_nope`, {
        ...ok,
        ...admin,
      })
      expect(unknown.status).toBe(404)
      expect(unknown.data.code).toBe("store_not_found")
      expect((await api.get(PATH, ok)).status).toBe(401)
    })
  },
})
