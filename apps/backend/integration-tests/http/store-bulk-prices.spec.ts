import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { asValue } from "@medusajs/framework/awilix"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import {
  COST_COMPONENT_KEYS,
  type CostModel,
} from "../../src/lib/pricing/cost-model"
import { PricingError } from "../../src/modules/pricing/errors"
import {
  COST_SOURCE_KEY,
  type CostSource,
} from "../../src/workflows/pricing/cost-source"
import { resolveStorePrices } from "../../src/workflows/pricing/store-prices"

/**
 * B148-05 bulk price preview and apply on real Medusa: preview writes
 * nothing; apply writes only the rows that pass the 20 % margin floor (cost
 * data FIXTURE: supplier cost EUR 10, other components 0, fee 0, NL VAT
 * 21 %), returns the rest with their status and an audit record.
 */

applyTestEnv()
process.env.STORES_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(180 * 1000)

/** Supplier cost FIXTURE; a variant in NO_COST has no cost data at all. */
const SUPPLIER_COST = 1000
const NO_COST = new Set<string>()

const costSource: CostSource = {
  async derive(store, variant_id) {
    if (NO_COST.has(variant_id))
      throw new PricingError("cost_unavailable", 409, "no supplier offer")
    return {
      cost_observed_at: new Date(),
      inputs: {
        cost_model: {
          version: "cost-v1",
          variant_id,
          store_id: store.id,
          market: store.market,
          currency: "eur",
          components: Object.fromEntries(
            COST_COMPONENT_KEYS.map((k) => [
              k,
              {
                amount_minor: k === "supplier_cost" ? SUPPLIER_COST : 0,
                currency: "eur",
                class: "known" as const,
                source_ref: `fixture:${k}`,
              },
            ])
          ) as CostModel["components"],
        },
        rule_set: {
          version: "fixture-bulk",
          min_contribution_margin_bp: 2000,
          max_change_bp: 10000,
          min_hours_between_changes: 0,
          rounding: "none",
        },
        evidence: {
          vat_bp: 2100,
          vat_basis: "test_configuration",
          fee_schedule: { fee_bp: 0, fee_fixed_minor: 0, class: "known" },
          competitor: { status: "unavailable" },
          demand: { status: "unavailable" },
        },
        exchange_rate: null,
        exchange_rate_max_age_s: 86400,
      },
    } as never
  },
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let storeId = ""
    const variantOf: Record<string, string> = {}
    const ok = { validateStatus: () => true }
    const post = (p: string, b: unknown, h = admin) =>
      api.post(p, b, { ...ok, ...h })
    const priceOf = (sku: string) =>
      resolveStorePrices(container).read(storeId, variantOf[sku], null)

    // EUR 30 keeps 20 %: net 24.79, cost 10. EUR 12 does not: net 9.91 < cost.
    const TEXT = [
      "sku;price",
      "DEMO-MUG-STD;30,00",
      "DEMO-TOTE-STD,12.00",
      "DEMO-CAP-STD,30",
      "DEMO-NOPE-XYZ,30",
      "DEMO-MUG-STD,31",
      "DEMO-NOTE-A6,abc",
    ].join("\n")

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      container.register(COST_SOURCE_KEY, asValue(costSource))
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "variant",
        fields: ["id", "sku"],
        filters: {
          sku: ["DEMO-MUG-STD", "DEMO-TOTE-STD", "DEMO-CAP-STD"],
        },
      })
      for (const v of data as any[]) variantOf[v.sku] = v.id
      NO_COST.add(variantOf["DEMO-CAP-STD"])
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "bulk-prices@example.test" })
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
        title: "bulk prices agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const r = await post("/admin/ac/stores", {
        name: "Bulk store",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://bulk.example.test",
        stock_location_id: seed.stock_location_id,
      })
      expect(r.status).toBe(201)
      storeId = r.data.store.id
    })

    it("preview judges every row and writes nothing", async () => {
      const r = await post(`/admin/ac/stores/${storeId}/prices/bulk/preview`, {
        text: TEXT,
      })
      expect(r.status).toBe(200)
      expect(r.data.rows.map((x: any) => [x.sku, x.status])).toEqual([
        ["DEMO-MUG-STD", "pass"],
        ["DEMO-TOTE-STD", "below_margin_floor"],
        ["DEMO-CAP-STD", "cost_data_missing"],
        ["DEMO-NOPE-XYZ", "unknown_sku"],
        ["DEMO-MUG-STD", "duplicate_sku"],
        ["DEMO-NOTE-A6", "invalid_price"],
      ])
      expect(r.data.rows[0]).toMatchObject({
        new_minor: 3000,
        floor_bp: 2000,
        variant_id: variantOf["DEMO-MUG-STD"],
      })
      expect(r.data.rows[0].margin_bp).toBeGreaterThanOrEqual(2000)
      expect(r.data.rows[1].margin_bp).toBeLessThan(2000)
      expect(r.data.summary).toMatchObject({ total: 6, passing: 1 })
      expect(await priceOf("DEMO-MUG-STD")).toBeNull()
    })

    it("apply writes only the passing rows, returns the rest and an audit record", async () => {
      const r = await post(`/admin/ac/stores/${storeId}/prices/bulk/apply`, {
        text: TEXT,
      })
      expect(r.status).toBe(200)
      expect(r.data.applied.map((x: any) => x.sku)).toEqual(["DEMO-MUG-STD"])
      expect(r.data.skipped).toHaveLength(5)
      expect(r.data.audit).toMatchObject({
        event: "bulk_price.applied",
        store_id: storeId,
        applied: 1,
        skipped: 5,
      })
      expect(r.data.audit.batch).toMatch(/^[0-9a-f]{32}$/)
      expect(await priceOf("DEMO-MUG-STD")).toBe(3000)
      expect(await priceOf("DEMO-TOTE-STD")).toBeNull()
      expect(await priceOf("DEMO-CAP-STD")).toBeNull()
      // the same price again is unchanged and is not written twice
      const again = await post(
        `/admin/ac/stores/${storeId}/prices/bulk/preview`,
        {
          rows: [{ sku: "DEMO-MUG-STD", price: "30.00" }],
        }
      )
      expect(again.data.rows[0].status).toBe("unchanged")
    })

    it("an API key gets 403; bad bodies get 400; an unknown store 404", async () => {
      const path = `/admin/ac/stores/${storeId}/prices/bulk/apply`
      expect(
        (
          await post(
            path,
            { rows: [{ sku: "DEMO-MUG-STD", price: 40 }] },
            apiKey
          )
        ).status
      ).toBe(403)
      expect((await post(path, {})).status).toBe(400)
      expect(
        (await post(path, { text: "A,1", rows: [{ sku: "A", price: 1 }] }))
          .status
      ).toBe(400)
      const many = Array.from({ length: 501 }, (_, i) => `SKU-${i},10`).join(
        "\n"
      )
      const tooMany = await post(path, { text: many })
      expect([tooMany.status, tooMany.data]).toEqual([
        400,
        expect.objectContaining({ code: "too_many_rows" }),
      ])
      const none = await post(path, { text: "sku,price\n\n" })
      expect([none.status, none.data.code]).toEqual([400, "no_rows"])
      expect(
        (
          await post("/admin/ac/stores/acstore_nope/prices/bulk/preview", {
            text: "DEMO-MUG-STD,30",
          })
        ).status
      ).toBe(404)
      // the runner resets the database per test: none of the refused calls wrote
      expect(await priceOf("DEMO-MUG-STD")).toBeNull()
    })
  },
})
