import { readFileSync } from "node:fs"
import { join } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { runImport } from "../../src/modules/catalogue-import/lib/run"
import {
  supplierSyncServices,
  type SupplierSyncServices,
} from "../../src/lib/supplier/sync/medusa"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import type {
  SupplierSettings,
  VariantLink,
  VariantLinkLookup,
} from "../../src/lib/supplier/sync/ports"
import type {
  CostObservation,
  StockObservation,
} from "../../src/lib/supplier/contract"

/**
 * Stock and cost synchronisation against real Postgres, Redis and Medusa
 * inventory workflows (supplier-pipeline.md sections 8, 9 and 15). The
 * supplier's products come from the existing catalogue importer under the
 * supplier's source ID. The registry (AG-004-02) and `supplier_catalogue`
 * (AG-004-04) are not merged yet, so their lookups are small fakes here.
 */

applyTestEnv()
jest.setTimeout(180 * 1000)

const SUP = "sync-sup"
const SAMPLES = join(__dirname, "../../src/scripts/catalogue-samples")

function supplierFeed() {
  const f = JSON.parse(
    readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8")
  )
  f.source.id = SUP
  for (const p of f.products) {
    p.external_id = `${SUP}-${p.external_id}`
    for (const v of p.variants) {
      v.external_id = `${SUP}-${v.external_id}`
      v.sku = `${SUP}-${v.sku}`.toUpperCase()
    }
  }
  return f
}

const settings: SupplierSettings = {
  id: SUP,
  currencies: ["EUR"],
  capabilities: { stock_full_snapshot: true, prices_full_snapshot: true },
  mapping: { ordering: "source_sequence" },
}

class Links implements VariantLinkLookup {
  map = new Map<string, VariantLink>()
  async findVariantLinks(supplierId: string, ids: string[]) {
    return supplierId === SUP
      ? ids.flatMap((i) => (this.map.has(i) ? [this.map.get(i)!] : []))
      : []
  }
}

const obs = (
  ext: string,
  over: Partial<StockObservation> = {}
): StockObservation => ({
  supplier_id: SUP,
  external_variant_id: ext,
  stock_state: "in_stock",
  quantity: 5,
  observed_at: new Date().toISOString(),
  run_id: "ssrun_int",
  source_sequence: "1",
  ...over,
})

const costObs = (
  ext: string,
  amount: string,
  over: Partial<CostObservation> = {}
): CostObservation => ({
  supplier_id: SUP,
  external_variant_id: ext,
  cost: { currency: "EUR", amount_minor: amount },
  cost_includes_vat: false,
  observed_at: new Date().toISOString(),
  run_id: "ssrun_int",
  source_sequence: "1",
  ...over,
})

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let sync: SupplierSyncServices
    const links = new Links()
    /** Feed variant external ID → Medusa variant ID. */
    const variantOf = new Map<string, string>()
    let seedVariantId: string
    const run = {
      mode: "incremental" as const,
      run_id: "ssrun_int",
      complete_snapshot: false,
    }

    async function level(variantId: string): Promise<number | null> {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["inventory_items.inventory_item_id"],
        filters: { id: variantId },
      })
      const item = (data[0] as any).inventory_items[0].inventory_item_id
      const [l] = await container
        .resolve(Modules.INVENTORY)
        .listInventoryLevels({
          inventory_item_id: item,
          location_id: seed.stock_location_id,
        })
      return l ? Number(l.stocked_quantity) : null
    }

    /** Everything a stock or cost run must never change, as JSON text. */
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
          "variants.price_set.prices.amount",
          "variants.price_set.prices.currency_code",
          "variants.price_set.prices.rules_count",
        ],
        filters: { external_id: { $like: `${SUP}:%` } },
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
              prices: [...(v.price_set?.prices ?? [])]
                .map((x: any) => ({ ...x, amount: String(x.amount) }))
                .sort((a: any, b: any) =>
                  `${a.currency_code}${a.amount}`.localeCompare(
                    `${b.currency_code}${b.amount}`
                  )
                ),
            },
          })),
      })
      return JSON.stringify({ products: products.map(norm), t })
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const feed = supplierFeed()
      const report = await runImport(container, {
        content: JSON.stringify(feed),
        format: "json",
        apply: true,
      })
      expect(report.status).toBe("completed")
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "sku", "product_id", "product.external_id"],
        filters: {
          sku: feed.products.flatMap((p: any) =>
            p.variants.map((v: any) => v.sku)
          ),
        },
      })
      for (const p of feed.products) {
        for (const v of p.variants) {
          const mv = (data as any[]).find((d) => d.sku === v.sku)
          variantOf.set(v.external_id, mv.id)
          links.map.set(v.external_id, {
            external_variant_id: v.external_id,
            variant_id: mv.id,
            product_id: mv.product_id,
          })
        }
      }
      // A seed (non-supplier) variant, wrongly linked: must never be touched.
      const { data: seedVariants } = await query.graph({
        entity: "product_variant",
        fields: ["id", "product.external_id"],
      })
      seedVariantId = (seedVariants as any[]).find(
        (v) => !v.product?.external_id?.startsWith(`${SUP}:`)
      ).id
      links.map.set("SEED-1", {
        external_variant_id: "SEED-1",
        variant_id: seedVariantId,
        product_id: "prod_seed",
      })
      sync = await supplierSyncServices(container, {
        suppliers: {
          getSupplier: async (id) => (id === SUP ? settings : null),
        },
        links,
      })
    })

    it("a stock-only run changes inventory levels and nothing else", async () => {
      const [a, b] = [...variantOf.keys()]
      const before = await catalogueSnapshot()
      const seedBefore = await level(seedVariantId)
      const r = await sync.stock.applyStock(
        SUP,
        [
          obs(a, { quantity: 7 }),
          obs(b, { stock_state: "out_of_stock", quantity: 0 }),
          obs("SEED-1", { quantity: 99 }),
        ],
        run
      )
      expect(r).toEqual([
        { external_variant_id: a, outcome: "applied" },
        { external_variant_id: b, outcome: "applied" },
        {
          external_variant_id: "SEED-1",
          outcome: "rejected",
          code: "not_owned",
        },
      ])
      expect(await level(variantOf.get(a)!)).toBe(7)
      expect(await level(variantOf.get(b)!)).toBe(0)
      expect(await level(seedVariantId)).toBe(seedBefore)
      expect(await catalogueSnapshot()).toBe(before)

      const offers = await (
        container.resolve(SUPPLIER_OFFER_MODULE) as any
      ).listSupplierOffers({ supplier_id: SUP })
      expect(
        offers.find((o: any) => o.external_variant_id === a)
      ).toMatchObject({
        stock_state: "in_stock",
        stock_quantity: 7,
        stock_source_sequence: "1",
        variant_id: variantOf.get(a),
      })

      // Repeat: a no-op. Older: stale, level kept. Newer: applied.
      expect(
        (await sync.stock.applyStock(SUP, [obs(a, { quantity: 7 })], run))[0]
          .outcome
      ).toBe("unchanged")
      expect(
        (
          await sync.stock.applyStock(
            SUP,
            [obs(a, { quantity: 1, source_sequence: "0" })],
            run
          )
        )[0].outcome
      ).toBe("stale_update")
      expect(await level(variantOf.get(a)!)).toBe(7)
      expect(
        (
          await sync.stock.applyStock(
            SUP,
            [obs(a, { quantity: 12, source_sequence: "2" })],
            run
          )
        )[0].outcome
      ).toBe("applied")
      expect(await level(variantOf.get(a)!)).toBe(12)
      expect(await catalogueSnapshot()).toBe(before)
    })

    it("a failed or empty feed and invalid observations change nothing", async () => {
      const ids = [...variantOf.keys()]
      const levels = await Promise.all(ids.map((i) => level(variantOf.get(i)!)))
      await expect(sync.stock.applyStock(SUP, [], run)).rejects.toMatchObject({
        code: "empty_feed",
      })
      const r = await sync.stock.applyStock(
        SUP,
        [
          obs(ids[0], { quantity: -3, source_sequence: "50" }),
          obs(ids[1], {
            stock_state: "out_of_stock",
            quantity: 4,
            source_sequence: "50",
          }),
        ],
        run
      )
      expect(r.map((x) => x.code)).toEqual([
        "invalid_quantity",
        "conflicting_stock",
      ])
      expect(
        await Promise.all(ids.map((i) => level(variantOf.get(i)!)))
      ).toEqual(levels)
    })

    it("full reconciliation marks absent offers unknown and keeps their level", async () => {
      // The test database is restored before each test: start from a known state.
      const [a, b] = [...variantOf.keys()]
      await sync.stock.applyStock(
        SUP,
        [obs(a, { quantity: 12 }), obs(b, { quantity: 4 })],
        run
      )
      const levelB = await level(variantOf.get(b)!)
      expect(levelB).toBe(4)
      const r = await sync.stock.applyStock(
        SUP,
        [obs(a, { quantity: 12, source_sequence: "3" })],
        {
          ...run,
          mode: "full_reconciliation",
          complete_snapshot: true,
        }
      )
      expect(r).toEqual([
        { external_variant_id: a, outcome: "unchanged" },
        {
          external_variant_id: b,
          outcome: "applied",
          code: "absent_from_snapshot",
        },
      ])
      const [offerB] = await (
        container.resolve(SUPPLIER_OFFER_MODULE) as any
      ).listSupplierOffers({ supplier_id: SUP, external_variant_id: b })
      expect(offerB).toMatchObject({
        stock_state: "unknown",
        stock_quantity: null,
      })
      expect(await level(variantOf.get(b)!)).toBe(levelB)
      const n = await sync.stock.markStale(
        SUP,
        new Date(Date.now() + 2 * 24 * 3600 * 1000)
      )
      expect(n).toBe(2)
      expect(await level(variantOf.get(b)!)).toBe(levelB)
    })

    it("a cost run stores supplier cost and leaves the Medusa price set unchanged", async () => {
      const [a, b] = [...variantOf.keys()]
      const before = await catalogueSnapshot()
      const levels = await Promise.all(
        [a, b].map((i) => level(variantOf.get(i)!))
      )
      const r1 = await sync.cost.applyCosts(
        SUP,
        [costObs(a, "412"), costObs(b, "380")],
        { run_id: "ssrun_c1", complete_snapshot: false }
      )
      expect(r1.map((x) => x.outcome)).toEqual(["applied", "applied"])
      // +5 %: applied with an alert. +50 %: pending review.
      const r2 = await sync.cost.applyCosts(
        SUP,
        [
          costObs(a, "433", { source_sequence: "2" }),
          costObs(b, "570", { source_sequence: "2" }),
        ],
        { run_id: "ssrun_c2", complete_snapshot: false }
      )
      expect(r2.map((x) => x.outcome)).toEqual(["applied", "pending_review"])
      const svc: any = container.resolve(SUPPLIER_OFFER_MODULE)
      const offers = await svc.listSupplierOffers({ supplier_id: SUP })
      expect(
        offers.find((o: any) => o.external_variant_id === a)
      ).toMatchObject({
        cost_amount_minor: "433",
        previous_cost_amount_minor: "412",
        cost_status: "valid",
      })
      expect(
        offers.find((o: any) => o.external_variant_id === b).cost_amount_minor
      ).toBe("380")
      const history = await svc.listSupplierCostHistories({ supplier_id: SUP })
      expect(history.map((h: any) => h.change_bp).sort()).toEqual(
        ["509", null, null].sort()
      )
      const alerts = await svc.listSupplierPriceAlerts({ supplier_id: SUP })
      const pending = alerts.find(
        (x: any) => x.type === "cost_change_over_threshold"
      )
      expect(pending.pending).toMatchObject({ amount_minor: "570" })
      expect(alerts.map((x: any) => x.type).sort()).toEqual([
        "cost_change_over_threshold",
        "cost_increase",
      ])

      // Repeat: no new history or alerts.
      await sync.cost.applyCosts(
        SUP,
        [
          costObs(a, "433", { source_sequence: "2" }),
          costObs(b, "570", { source_sequence: "2" }),
        ],
        { run_id: "ssrun_c3", complete_snapshot: false }
      )
      expect(
        await svc.listSupplierCostHistories({ supplier_id: SUP })
      ).toHaveLength(3)
      expect(
        await svc.listSupplierPriceAlerts({ supplier_id: SUP })
      ).toHaveLength(2)

      expect(
        await sync.cost.acknowledgeAlert(pending.id, "accept", "user_test")
      ).toMatchObject({ resolution: "accepted", applied: true })
      const [ob] = await svc.listSupplierOffers({
        supplier_id: SUP,
        external_variant_id: b,
      })
      expect(ob.cost_amount_minor).toBe("570")
      expect(
        await svc.listSupplierCostHistories({ supplier_id: SUP })
      ).toHaveLength(4)

      // An invalid feed changes no cost.
      const r3 = await sync.cost.applyCosts(
        SUP,
        [costObs(a, "4.33", { source_sequence: "9" })],
        { run_id: "ssrun_c4", complete_snapshot: false }
      )
      expect(r3[0]).toMatchObject({
        outcome: "rejected",
        code: "invalid_amount",
      })
      const [oa] = await svc.listSupplierOffers({
        supplier_id: SUP,
        external_variant_id: a,
      })
      expect(oa).toMatchObject({
        cost_amount_minor: "433",
        cost_status: "invalid",
      })

      expect(await catalogueSnapshot()).toBe(before)
      expect(
        await Promise.all([a, b].map((i) => level(variantOf.get(i)!)))
      ).toEqual(levels)
    })
  },
})
