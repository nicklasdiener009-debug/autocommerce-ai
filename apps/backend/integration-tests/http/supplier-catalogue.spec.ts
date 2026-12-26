import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { withGpsr } from "../fixtures/gpsr"
import { runImport } from "../../src/modules/catalogue-import/lib/run"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { SupplierCatalogueSync } from "../../src/lib/supplier/mapping"
import { SUPPLIER_CATALOGUE_MODULE } from "../../src/modules/supplier-catalogue"
import type { CanonicalProduct } from "../../src/lib/supplier/contract"

/**
 * Supplier catalogue mapping end to end (supplier-pipeline.md 7.2, AG-004-04
 * brief item 7): canonical batch → catalogue import (supplier profile) →
 * Medusa; repeated batch is a no-op; an update needs confirmation; seed
 * products are untouched; links, provenance and match candidates. Real
 * Postgres and Redis, synthetic suppliers only.
 */

applyTestEnv()
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
jest.setTimeout(180 * 1000)

const T = "2026-12-01T10:00:00Z"
function canonical(
  supplier: string,
  id: string,
  over: Partial<CanonicalProduct> = {},
  variants?: CanonicalProduct["variants"]
): CanonicalProduct {
  return {
    supplier_id: supplier,
    external_product_id: id,
    brand: "Acme",
    content: {
      "de-DE": { title: `Tasse ${id}`, description: "<p>Steingut</p>" },
    },
    attributes: [
      { key: "weight", value: "300", unit: "g", original: "0,3 kg" },
    ],
    images: ["https://img.example.test/mug.jpg"],
    variants: variants ?? [
      {
        external_variant_id: `${id}-S`,
        sku: `${supplier}-${id}-S`.toUpperCase(),
        gtin: "4006381333931",
        mpn: `MPN-${id}`,
        options: { Größe: "S" },
        attributes: [],
        cost: { currency: "EUR", amount_minor: "450" },
        stock_state: "in_stock",
        quantity: 8,
      },
      {
        external_variant_id: `${id}-M`,
        options: { Größe: "M" },
        attributes: [],
        stock_state: "unknown",
      },
    ],
    observed_at: T,
    run_id: "ssrun_test_1",
    provenance: {
      content: {
        supplier_id: supplier,
        external_record_id: id,
        source_path: "$.products[].name",
        run_id: "ssrun_test_1",
        observed_at: T,
        status: "valid",
      },
    },
    ...over,
  }
}

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let sync: SupplierCatalogueSync
    const links = () => container.resolve(SUPPLIER_CATALOGUE_MODULE) as any

    async function product(supplier: string, id: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: [
          "id",
          "title",
          "description",
          "status",
          "updated_at",
          "variants.id",
          "variants.sku",
          "variants.price_set.prices.amount",
          "variants.inventory_items.inventory_item_id",
        ],
        filters: { external_id: `sup-${supplier}:${id}` },
      })
      return data[0] as any
    }
    async function level(itemId: string) {
      const [l] = await container
        .resolve(Modules.INVENTORY)
        .listInventoryLevels({
          inventory_item_id: itemId,
          location_id: seed.stock_location_id,
        })
      return l ? Number(l.stocked_quantity) : null
    }
    async function seedSnapshot() {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: [
          "id",
          "title",
          "status",
          "updated_at",
          "variants.sku",
          "variants.price_set.prices.amount",
        ],
        filters: { handle: seed.product_handles },
      })
      expect(data.length).toBe(seed.product_handles.length)
      return JSON.stringify(
        (data as any[]).sort((a, b) => (a.id < b.id ? -1 : 1))
      )
    }
    const p2 = () =>
      canonical("alpha", "P-2", { brand: "Other" }, [
        {
          external_variant_id: "P-2-X",
          attributes: [],
          stock_state: "unknown",
        },
      ])
    async function firstBatch() {
      const r = await sync.applyProducts(
        "alpha",
        [canonical("alpha", "P-1"), p2()],
        {
          run_id: "ssrun_test_1",
          apply: true,
          confirm_updates: false,
        }
      )
      expect(r.counts).toMatchObject({ create: 2, applied: 2 })
      return r
    }

    // The runner truncates the database after every test, so each test seeds
    // and builds its own prerequisites.
    beforeEach(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      expect(seed.product_handles.length).toBeGreaterThan(0)
      sync = new SupplierCatalogueSync(container, {
        rules: async () => ({ currencies: [], categories: ["kitchen"] }),
      })
    })

    it("first batch creates drafts without selling prices, stock 0, links and provenance; quarantines bad records", async () => {
      const before = await seedSnapshot()
      const bad = canonical("alpha", "P-BAD", {
        content: { "nl-NL": { title: "Alleen NL" } },
      })
      const r = await sync.applyProducts(
        "alpha",
        [canonical("alpha", "P-1"), p2(), bad],
        { run_id: "ssrun_test_1", apply: true, confirm_updates: false }
      )
      expect(r.status).toBe("completed")
      expect(r.counts).toMatchObject({
        received: 3,
        valid: 2,
        quarantined: 1,
        create: 2,
        applied: 2,
        links_created: 2,
      })
      expect(r.quarantine).toEqual([
        expect.objectContaining({
          external_record_id: "P-BAD",
          position: 3,
          errors: [expect.objectContaining({ code: "missing_base_locale" })],
        }),
      ])

      const p1 = await product("alpha", "P-1")
      expect(p1.status).toBe("draft")
      expect(p1.description).toBe("Steingut")
      expect(p1.variants).toHaveLength(2)
      for (const v of p1.variants) {
        expect(v.price_set?.prices ?? []).toEqual([])
        expect(await level(v.inventory_items[0].inventory_item_id)).toBe(0)
      }
      expect(p1.variants.map((v: any) => v.sku).sort()).toEqual([
        "ALPHA-P-1-S",
        "alpha-P-1-M",
      ])

      const link = (
        await links().listSupplierProductLinks({
          supplier_id: "alpha",
          external_product_id: "P-1",
        })
      )[0]
      expect(link).toMatchObject({
        product_id: p1.id,
        last_result: "applied",
        last_run_id: "ssrun_test_1",
        last_catalogue_import_run_id: r.catalogue_import_run_id,
      })
      expect(link.provenance.groups.content.source_path).toBe(
        "$.products[].name"
      )
      expect(link.provenance.groups.identity.source_path).toBe("unreported")
      expect(link.data.attributes).toEqual([
        { key: "weight", value: "300", unit: "g", original: "0,3 kg" },
      ])
      expect(JSON.stringify(link)).not.toMatch(/amount_minor|AI generated/i)

      const refs = await links().findVariantLinks("alpha", [
        "P-1-S",
        "P-1-M",
        "nope",
      ])
      expect(refs.map((x: any) => x.external_variant_id).sort()).toEqual([
        "P-1-M",
        "P-1-S",
      ])
      expect(
        refs.every(
          (x: any) =>
            x.product_id === p1.id && x.variant_id?.startsWith("variant_")
        )
      ).toBe(true)
      expect(await seedSnapshot()).toBe(before)
    })

    it("repeating the identical batch is a no-op in the catalogue", async () => {
      await firstBatch()
      const before = await product("alpha", "P-1")
      const r = await sync.applyProducts(
        "alpha",
        [canonical("alpha", "P-1"), p2()],
        { run_id: "ssrun_test_2", apply: true, confirm_updates: false }
      )
      expect(r.counts).toMatchObject({
        unchanged: 2,
        applied: 0,
        create: 0,
        update: 0,
        update_minor: 0,
        links_created: 0,
      })
      const after = await product("alpha", "P-1")
      expect(after.updated_at).toEqual(before.updated_at)
    })

    it("a content change needs confirmation; with it the change is applied", async () => {
      await firstBatch()
      const changed = canonical("alpha", "P-1", {
        content: { "de-DE": { title: "Neue Tasse", description: "Steingut" } },
      })
      const r = await sync.applyProducts("alpha", [changed], {
        run_id: "ssrun_test_3",
        apply: true,
        confirm_updates: false,
      })
      expect(r.counts).toMatchObject({
        update: 1,
        needs_confirmation: 1,
        applied: 0,
      })
      expect((await product("alpha", "P-1")).title).toBe("Tasse P-1")
      const link = (
        await links().listSupplierProductLinks({
          supplier_id: "alpha",
          external_product_id: "P-1",
        })
      )[0]
      expect(link.last_result).toBe("needs_confirmation")
      expect(link.last_catalogue_import_run_id).not.toBe(
        r.catalogue_import_run_id
      )

      const ok = await sync.applyProducts("alpha", [changed], {
        run_id: "ssrun_test_4",
        apply: true,
        confirm_updates: true,
      })
      expect(ok.counts).toMatchObject({ applied: 1 })
      expect((await product("alpha", "P-1")).title).toBe("Neue Tasse")
    })

    it("an update without subtitle, description or Dutch description keeps operator text (AG8-34)", async () => {
      await firstBatch()
      const p1 = await product("alpha", "P-1")
      await updateProductsWorkflow(container).run({
        input: {
          products: [
            {
              id: p1.id,
              subtitle: "Handgemacht",
              description: "Vom Operator geschrieben",
            },
          ],
        },
      })
      const translation = container.resolve(Modules.TRANSLATION) as any
      await translation.createTranslations([
        {
          reference: "product",
          reference_id: p1.id,
          locale_code: "nl-NL",
          translations: {
            title: "Mok",
            description: "Door de operator geschreven",
          },
        },
      ])
      const changed = canonical("alpha", "P-1", {
        content: {
          "de-DE": { title: "Neue Tasse" },
          "nl-NL": { title: "Nieuwe mok" },
        },
      })
      const r = await sync.applyProducts("alpha", [changed], {
        run_id: "ssrun_test_34",
        apply: true,
        confirm_updates: true,
      })
      expect(r.counts).toMatchObject({ update: 1, applied: 1 })
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["title", "subtitle", "description"],
        filters: { id: p1.id },
      })
      expect(data[0]).toMatchObject({
        title: "Neue Tasse",
        subtitle: "Handgemacht",
        description: "Vom Operator geschrieben",
      })
      const rows = await translation.listTranslations({
        reference_id: p1.id,
        reference: "product",
      })
      const nl = rows.find((t: any) => t.locale_code === "nl-NL")
      const de = rows.find((t: any) => t.locale_code === "de-DE")
      expect(nl.translations).toMatchObject({
        title: "Nieuwe mok",
        description: "Door de operator geschreven",
      })
      expect(de.translations.title).toBe("Neue Tasse")
      expect(de.translations.description).toBe("Steingut")
      // Repeating the same batch is a no-op (no perpetual description change).
      const again = await sync.applyProducts("alpha", [changed], {
        run_id: "ssrun_test_35",
        apply: true,
        confirm_updates: false,
      })
      expect(again.counts).toMatchObject({ unchanged: 1, applied: 0 })
    })

    it("a GTIN change on a known variant needs confirmation", async () => {
      await firstBatch()
      const base = canonical("alpha", "P-1")
      base.variants[0].gtin = "96385074"
      const r = await sync.applyProducts("alpha", [base], {
        run_id: "ssrun_test_5",
        apply: true,
        confirm_updates: false,
      })
      expect(r.counts.gtin_needs_confirmation).toBe(1)
      expect(r.results).toEqual([
        expect.objectContaining({
          external_product_id: "P-1",
          result: "needs_confirmation",
        }),
      ])
      const vl = await links().listSupplierVariantLinks({
        supplier_id: "alpha",
        external_variant_id: "P-1-S",
      })
      expect(vl[0].gtin14).toBe("04006381333931")
    })

    it("seed products stay protected: a supplier SKU owned by a seed product is a conflict", async () => {
      const before = await seedSnapshot()
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["sku"],
        filters: { product: { handle: seed.product_handles[0] } } as any,
      })
      const seedSku = (data as any[])[0].sku
      const clash = canonical("alpha", "P-3", {}, [
        {
          external_variant_id: "P-3-S",
          sku: seedSku,
          attributes: [],
          stock_state: "unknown",
        },
      ])
      const r = await sync.applyProducts("alpha", [clash], {
        run_id: "ssrun_test_6",
        apply: true,
        confirm_updates: true,
      })
      expect(r.counts).toMatchObject({ conflict: 1, applied: 0 })
      expect(await product("alpha", "P-3")).toBeUndefined()
      expect(await seedSnapshot()).toBe(before)
    })

    it("preview writes nothing to the catalogue or the link table", async () => {
      const r = await sync.applyProducts("alpha", [canonical("alpha", "P-9")], {
        run_id: "ssrun_test_7",
        apply: false,
        confirm_updates: false,
      })
      expect(r.counts).toMatchObject({ create: 1, would_apply: 1, applied: 0 })
      expect(await product("alpha", "P-9")).toBeUndefined()
      expect(
        await links().listSupplierProductLinks({
          supplier_id: "alpha",
          external_product_id: "P-9",
        })
      ).toEqual([])
    })

    it("the same GTIN from another supplier proposes a match candidate; nothing is merged", async () => {
      await firstBatch()
      const r = await sync.applyProducts("bravo", [canonical("bravo", "Q-1")], {
        run_id: "ssrun_test_8",
        apply: true,
        confirm_updates: false,
      })
      expect(r.counts.match_candidates_created).toBeGreaterThanOrEqual(1)
      const cands = await links().listSupplierMatchCandidates({
        kind: "same_gtin",
      })
      expect(cands).toEqual([
        expect.objectContaining({
          status: "proposed",
          match_key: "04006381333931",
          supplier_a_id: expect.any(String),
        }),
      ])
      expect(new Set([cands[0].supplier_a_id, cands[0].supplier_b_id])).toEqual(
        new Set(["alpha", "bravo"])
      )
      // Two separate Medusa products remain.
      expect((await product("alpha", "P-1")).id).not.toBe(
        (await product("bravo", "Q-1")).id
      )
      const decided = await links().decideMatchCandidate(
        cands[0].id,
        "different",
        { actor_id: "user_test", note: "different glaze" }
      )
      expect(decided).toMatchObject({
        status: "different",
        decided_by: "user_test",
      })
      // A plain actor ID string is recorded too; no actor is refused (AG8-35).
      expect(
        await links().decideMatchCandidate(cands[0].id, "different", "user_2")
      ).toMatchObject({ decided_by: "user_2", note: null })
      await expect(
        links().decideMatchCandidate(cands[0].id, "ignored", { actor_id: " " })
      ).rejects.toThrow(/actor required/)
      // A re-run never resets the decision or duplicates the pair.
      const again = await sync.applyProducts(
        "bravo",
        [canonical("bravo", "Q-1")],
        { run_id: "ssrun_test_9", apply: true, confirm_updates: false }
      )
      expect(again.counts.match_candidates_created).toBe(0)
      expect(
        (await links().retrieveSupplierMatchCandidate(cands[0].id)).status
      ).toBe("different")
    })

    it("concurrent proposals of the same pair count as already proposed (AG8-36)", async () => {
      await firstBatch()
      await sync.applyProducts("bravo", [canonical("bravo", "Q-1")], {
        run_id: "ssrun_test_36",
        apply: true,
        confirm_updates: false,
      })
      const svc = links()
      for (const c of await svc.listSupplierMatchCandidates({}))
        await svc.deleteSupplierMatchCandidates(c.id)
      const linkIds = (
        await svc.listSupplierProductLinks({ supplier_id: "bravo" })
      ).map((l: any) => l.id)
      const results = await Promise.all([
        svc.proposeMatchCandidates(linkIds),
        svc.proposeMatchCandidates(linkIds),
        svc.proposeMatchCandidates(linkIds),
      ])
      const cands = await svc.listSupplierMatchCandidates({})
      expect(cands.length).toBeGreaterThanOrEqual(1)
      expect(results.reduce((a: number, b: number) => a + b, 0)).toBe(
        cands.length
      )
    })

    it("supplier and operator feeds never share a source namespace (contract v1.3, M4)", async () => {
      await firstBatch()
      const p1 = await product("alpha", "P-1")
      expect(p1).toBeDefined()
      const sample = withGpsr(
        JSON.parse(
          readFileSync(
            join(
              __dirname,
              "../../src/scripts/catalogue-samples/demo-supplier.json"
            ),
            "utf8"
          )
        )
      )
      // An operator feed (admin route and CLI both call runImport with the
      // feed profile) may not use the reserved supplier source namespace.
      const refused = await runImport(container, {
        content: JSON.stringify({ ...sample, source: { id: "sup-alpha" } }),
        format: "json",
        apply: true,
        confirm_updates: true,
        publish: true,
      })
      expect(refused).toMatchObject({
        status: "failed",
        fatal: { code: "config_invalid" },
      })
      // An operator feed named like the supplier itself gets its own products.
      sample.products[0].external_id = "P-1"
      const own = await runImport(container, {
        content: JSON.stringify({ ...sample, source: { id: "alpha" } }),
        format: "json",
        apply: true,
        confirm_updates: true,
      })
      expect(own.status).toBe("completed")
      expect(own.records[0]).toMatchObject({
        external_id: "P-1",
        action: "create",
      })
      const after = await product("alpha", "P-1")
      expect(after.updated_at).toEqual(p1.updated_at)
      expect(after.title).toBe(p1.title)
      expect(after.id).not.toBe(own.records[0].product_id)
    })

    it("a variant ID that belongs to another product of the supplier is quarantined", async () => {
      await firstBatch()
      const moved = canonical("alpha", "P-4", {}, [
        {
          external_variant_id: "P-1-S",
          sku: "MOVED-SKU",
          attributes: [],
          stock_state: "unknown",
        },
      ])
      const r = await sync.applyProducts("alpha", [moved], {
        run_id: "ssrun_test_10",
        apply: true,
        confirm_updates: true,
      })
      expect(r.quarantine).toEqual([
        expect.objectContaining({
          external_record_id: "P-4",
          errors: [expect.objectContaining({ code: "duplicate_external_id" })],
        }),
      ])
      expect(await product("alpha", "P-4")).toBeUndefined()
    })
  },
})
