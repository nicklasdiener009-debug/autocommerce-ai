import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  SupplierTestServer,
  acmeCatalogue,
} from "../fixtures/supplier-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import {
  acmeTestSupplier,
} from "../../src/lib/supplier/connectors/examples/acme-test"
import { supplierSourceId } from "../../src/lib/supplier/source-id"
import {
  buildPipelinePorts,
  pipelineModulesRegistered,
} from "../../src/lib/supplier/orchestrator/wiring"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"

applyTestEnv()
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "1000"
process.env.CATALOGUE_IMPORT_RATE_LIMIT = "1000"
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
process.env.SUPPLIER_ACME_TEST__API_KEY = "fixture-only-secret"
jest.setTimeout(180 * 1000)

const BASE = "/admin/ac/suppliers"
const SUPPLIER_ID = "acme-test"
const AUTH_VALUE = "fixture-only-secret"
const SOURCE = supplierSourceId(SUPPLIER_ID)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    const server = new SupplierTestServer()
    const ok = { validateStatus: () => true }

    const post = (path: string, body: unknown) =>
      api.post(`${BASE}${path}`, body, { ...ok, ...admin })
    const get = (path: string) => api.get(`${BASE}${path}`, { ...ok, ...admin })

    async function sync(id: string, body: Record<string, unknown>) {
      const r = await post(`/${id}/sync`, body)
      if (r.status !== 202) return r
      expect(r.data.run.status).toBe("running")
      for (let i = 0; i < 300; i++) {
        const report = await get(`/runs/${r.data.run.id}`)
        if (report.data.run?.status !== "running") return report
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      throw new Error("real supplier run did not finish")
    }

    async function catalogueSnapshot(): Promise<string> {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: [
          "id",
          "title",
          "subtitle",
          "description",
          "handle",
          "status",
          "thumbnail",
          "metadata",
          "images.url",
          "images.rank",
          "variants.id",
          "variants.title",
          "variants.sku",
          "variants.manage_inventory",
          "variants.allow_backorder",
          "variants.price_set.id",
          "variants.price_set.prices.id",
          "variants.price_set.prices.amount",
          "variants.price_set.prices.title",
          "variants.price_set.prices.currency_code",
          "variants.price_set.prices.min_quantity",
          "variants.price_set.prices.max_quantity",
          "variants.price_set.prices.rules_count",
          "variants.price_set.prices.price_rules.id",
          "variants.price_set.prices.price_rules.attribute",
          "variants.price_set.prices.price_rules.value",
          "variants.price_set.prices.price_rules.operator",
          "variants.price_set.prices.price_rules.priority",
          "variants.price_set.prices.price_list.id",
          "variants.price_set.prices.price_list.title",
          "variants.price_set.prices.price_list.status",
          "variants.price_set.prices.price_list.type",
          "variants.price_set.prices.price_list.starts_at",
          "variants.price_set.prices.price_list.ends_at",
          "variants.price_set.prices.price_list.metadata",
          "variants.price_set.prices.price_list.rules_count",
          "variants.price_set.prices.price_list.price_list_rules.id",
          "variants.price_set.prices.price_list.price_list_rules.attribute",
          "variants.price_set.prices.price_list.price_list_rules.value",
          "variants.price_set.prices.price_list.price_list_rules.operator",
          "variants.price_set.prices.price_list.price_list_rules.priority",
        ],
        filters: { external_id: { $like: `${SOURCE}:%` } },
      })
      const products = (data as any[]).sort((a, b) => a.id.localeCompare(b.id))
      const refIds = products.flatMap((p) => [
        p.id,
        ...p.variants.map((v: any) => v.id),
      ])
      const translations = await (
        container.resolve(Modules.TRANSLATION) as any
      ).listTranslations({ reference_id: refIds }, { take: null })
      const t = translations
        .map((x: any) => ({
          r: x.reference_id,
          l: x.locale_code,
          t: x.translations,
        }))
        .sort((a: any, b: any) => `${a.r}${a.l}`.localeCompare(`${b.r}${b.l}`))
      const norm = (p: any) => ({
        ...p,
        images: [...(p.images ?? [])].sort((a: any, b: any) => a.rank - b.rank),
        variants: [...p.variants]
          .sort((a: any, b: any) => a.id.localeCompare(b.id))
          .map((v: any) => ({
            ...v,
            price_set: {
              id: v.price_set?.id ?? null,
              prices: [...(v.price_set?.prices ?? [])]
                .map((x: any) => ({
                  ...x,
                  amount: String(x.amount),
                  price_rules: [...(x.price_rules ?? [])].sort((a: any, b: any) =>
                    `${a.attribute}${a.operator}${a.value}${a.priority}`.localeCompare(
                      `${b.attribute}${b.operator}${b.value}${b.priority}`
                    )
                  ),
                  price_list: x.price_list
                    ? {
                        ...x.price_list,
                        price_list_rules: [
                          ...(x.price_list.price_list_rules ?? []),
                        ].sort((a: any, b: any) =>
                          `${a.attribute}${a.operator}${a.value}${a.priority}`.localeCompare(
                            `${b.attribute}${b.operator}${b.value}${b.priority}`
                          )
                        ),
                      }
                    : null,
                }))
                .sort((a: any, b: any) =>
                  `${a.currency_code}${a.amount}`.localeCompare(
                    `${b.currency_code}${b.amount}`
                  )
                ),
            },
          })),
      })
      return JSON.stringify({ products: products.map(norm), translations: t })
    }

    async function currentLevel(sku: string): Promise<number | null> {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "sku", "inventory_items.inventory_item_id"],
        filters: { sku },
      })
      const variant = (data as any[])[0]
      expect(variant).toBeDefined()
      const itemId = variant.inventory_items[0].inventory_item_id
      const [level] = await container
        .resolve(Modules.INVENTORY)
        .listInventoryLevels({
          inventory_item_id: itemId,
          location_id: seed.stock_location_id,
        })
      return level ? Number(level.stocked_quantity) : null
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      await server.start()
      server.requireHeader = { name: "X-Api-Key", value: AUTH_VALUE }
      server.products = acmeCatalogue(1)

      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "supplier-real-e2e@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
        provider_identities: [
          {
            provider: "emailpass",
            entity_id: "supplier-real-e2e@example.test",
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

      const supplier = acmeTestSupplier(server.baseUrl, {
        feed: { kind: "https", url: "https://feeds.example.test/acme.json" },
        categories: ["test-category"],
      })
      const createInput: Record<string, unknown> = { ...supplier }
      for (const field of [
        "status",
        "health",
        "last_attempted_sync_at",
        "last_successful_sync_at",
      ]) {
        delete createInput[field]
      }
      const registry = container.resolve(SUPPLIER_MODULE) as any
      await registry.createSupplier(createInput)
      await registry.setStatus(SUPPLIER_ID, "active")
    })

    afterAll(async () => {
      await server.stop()
    })

    it("runs the real registry, connector, mapper, catalogue, stock and cost ports against the local fixture", async () => {
      expect(pipelineModulesRegistered(container)).toBe(true)

      server.reset()
      server.requireHeader = { name: "X-Api-Key", value: AUTH_VALUE }
      server.products = acmeCatalogue(1)

      const observationNow = Date.now()
      const first = await sync(SUPPLIER_ID, { kind: "full_import" })
      expect(first.status).toBe(200)
      expect(first.data.run).toMatchObject({
        domain: "catalogue",
        kind: "full_import",
        status: "succeeded",
        counts: { applied: 1, quarantined: 0 },
      })
      expect(server.requests.some((r) => r.path === "/v1/products")).toBe(true)
      expect(server.requests.every((r) => r.authPresent)).toBe(true)

      const links = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      const saved = await links.findProductLinks(SUPPLIER_ID, ["ACME-P1"])
      expect(saved.has("ACME-P1")).toBe(true)

      const repeated = await sync(SUPPLIER_ID, { kind: "full_import" })
      expect(repeated.status).toBe(200)
      expect(repeated.data.run.counts).toMatchObject({
        applied: 0,
        unchanged: 1,
      })

      const beforeStock = await catalogueSnapshot()
      const product = server.products[0]
      product.updated_at = new Date(
        observationNow - 2 * 60 * 1000
      ).toISOString()
      product.variants[0].qty = 37
      const stock = await sync(SUPPLIER_ID, { kind: "stock_only" })
      expect(stock.status).toBe(200)
      expect(stock.data.run.counts.applied).toBe(2)
      expect(await currentLevel("ACME-1-S")).toBe(37)
      expect(await currentLevel("ACME-1-M")).toBe(11)
      expect(await catalogueSnapshot()).toBe(beforeStock)

      product.updated_at = new Date(
        observationNow - 4 * 60 * 1000
      ).toISOString()
      product.variants[0].qty = 12
      const stale = await sync(SUPPLIER_ID, { kind: "stock_only" })
      expect(stale.status).toBe(200)
      expect(stale.data.run.counts).toMatchObject({ applied: 0, stale: 2 })
      expect(await currentLevel("ACME-1-S")).toBe(37)
      expect(await currentLevel("ACME-1-M")).toBe(11)
      expect(await catalogueSnapshot()).toBe(beforeStock)

      const beforeCost = await catalogueSnapshot()
      product.updated_at = new Date(observationNow - 60 * 1000).toISOString()
      product.variants[0].net_price = "11,50"
      const price = await sync(SUPPLIER_ID, { kind: "price_only" })
      expect(price.status).toBe(200)
      expect(price.data.run.counts.applied).toBe(2)
      const offers = await buildPipelinePorts(container).offers.listOffers(
        SUPPLIER_ID,
        ["ACME-P1-S"]
      )
      expect(offers[0].cost).toEqual({
        currency: "EUR",
        amount_minor: "1150",
      })
      expect(await catalogueSnapshot()).toBe(beforeCost)
    })
  },
})
