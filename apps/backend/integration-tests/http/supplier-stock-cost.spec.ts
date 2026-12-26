import { readFileSync } from "node:fs"
import { join } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { runImport } from "../../src/modules/catalogue-import/lib/run"
import {
  medusaInventory,
  offerStoreFromModule,
  reconcileReleasedStock,
  restoreReservedFloor,
  stockHoldStoreFromModule,
  supplierSyncServices,
  type SupplierSyncServices,
} from "../../src/lib/supplier/sync/medusa"
import { updateInventoryLevelsWorkflow } from "@medusajs/medusa/core-flows"
import sweep from "../../src/jobs/supplier-stock-release-sweep"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import { SUPPLIER_ORDER_MODULE } from "../../src/modules/supplier-order"
import { SimulationSupplierOrderConnector } from "../../src/lib/supplier-orders/simulation"
import { releaseShippedReservations } from "../../src/lib/supplier-orders/release-shipped"
import { reReserveRoutedLines } from "../../src/lib/supplier-orders/release-cancelled"
import supplierShipmentRelease, {
  config as shipmentReleaseConfig,
} from "../../src/subscribers/supplier-shipment-release"

const NOW_ISO = "2026-12-12T23:59:00.000Z"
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
/** Catalogue source of the supplier (contract v1.3: reserved `sup-` namespace). */
const SOURCE = `sup-${SUP}`
const SAMPLES = join(__dirname, "../../src/scripts/catalogue-samples")

function supplierFeed() {
  const f = JSON.parse(
    readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8")
  )
  f.source.id = SOURCE
  for (const p of f.products) {
    // Supplier catalogue runs never set a status (publishing stays manual).
    delete p.status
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
    let operatorVariantId: string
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
        // The reserved `sup-` namespace is only open to the supplier profile (M4).
        profile: "supplier",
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
        fields: ["id", "product.id", "product.external_id"],
      })
      seedVariantId = (seedVariants as any[]).find(
        (v) => !v.product?.external_id?.startsWith(`${SOURCE}:`)
      ).id
      links.map.set("SEED-1", {
        external_variant_id: "SEED-1",
        variant_id: seedVariantId,
        product_id: "prod_seed",
      })
      // An operator-import product under the bare supplier ID (`<id>:x`):
      // not the supplier's product (contract v1.3, security M4).
      const productModule = container.resolve(Modules.PRODUCT)
      const operatorVariant = (seedVariants as any[]).find(
        (v) =>
          v.product?.id !==
            (seedVariants as any[]).find((x) => x.id === seedVariantId).product
              ?.id && !v.product?.external_id
      )
      operatorVariantId = operatorVariant.id
      await productModule.updateProducts(operatorVariant.product.id, {
        external_id: `${SUP}:OP-1`,
      })
      links.map.set("OP-1", {
        external_variant_id: "OP-1",
        variant_id: operatorVariantId,
        product_id: operatorVariant.product.id,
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

    it("out_of_stock with an open reservation keeps stocked at the reserved quantity (AG8-21)", async () => {
      const [a] = [...variantOf.keys()]
      const vid = variantOf.get(a)!
      await sync.stock.applyStock(SUP, [obs(a, { quantity: 6 })], run)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["inventory_items.inventory_item_id"],
        filters: { id: vid },
      })
      const item = (data[0] as any).inventory_items[0].inventory_item_id
      const inventory = container.resolve(Modules.INVENTORY)
      await inventory.createReservationItems([
        {
          inventory_item_id: item,
          location_id: seed.stock_location_id,
          quantity: 3,
        },
      ])
      // Evidence of Medusa's own rule: a direct write below the reservation.
      const direct = await updateInventoryLevelsWorkflow(container)
        .run({
          input: {
            updates: [
              {
                inventory_item_id: item,
                location_id: seed.stock_location_id,
                stocked_quantity: 0,
              },
            ],
          },
          throwOnError: true,
        })
        .then(
          () => "accepted",
          () => "refused"
        )
      console.log(
        `AG8-21 evidence: Medusa ${direct} stocked_quantity 0 below reserved 3`
      )
      if (direct === "accepted") {
        await updateInventoryLevelsWorkflow(container).run({
          input: {
            updates: [
              {
                inventory_item_id: item,
                location_id: seed.stock_location_id,
                stocked_quantity: 6,
              },
            ],
          },
        })
      }
      const r = await sync.stock.applyStock(
        SUP,
        [
          obs(a, {
            stock_state: "out_of_stock",
            quantity: 0,
            source_sequence: "2",
          }),
        ],
        run
      )
      expect(r).toEqual([
        {
          external_variant_id: a,
          outcome: "applied",
          code: "level_clamped_to_reserved",
        },
      ])
      const [l] = await inventory.listInventoryLevels({
        inventory_item_id: item,
        location_id: seed.stock_location_id,
      })
      expect(Number(l.stocked_quantity)).toBe(3)
      expect(Number(l.reserved_quantity)).toBe(3)
    })

    /** Inventory item of a variant and its level at the seed location. */
    async function itemLevel(variantId: string) {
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
      return {
        item,
        stocked: Number(l.stocked_quantity),
        reserved: Number(l.reserved_quantity),
      }
    }

    it("B128-01: a reservation taken between the sync's read and its write never leaves stocked below reserved", async () => {
      const [, b] = [...variantOf.keys()]
      const vid = variantOf.get(b)!
      const inventory = container.resolve(Modules.INVENTORY)
      const port = medusaInventory(container, seed.stock_location_id)
      await port.setLevels([
        {
          inventory_item_id: (await itemLevel(vid)).item,
          quantity: 4,
          create: false,
        },
      ])
      // The sync reads the level: nothing reserved yet.
      const read = (await port.loadVariants([vid])).get(vid)!.items[0]
      expect(read.reserved).toBe(0)
      // A checkout completes in between (Medusa reserves under the item lock).
      const [r] = await inventory.createReservationItems([
        {
          inventory_item_id: read.inventory_item_id,
          location_id: seed.stock_location_id,
          quantity: 2,
        },
      ])
      // The sync then writes what it planned from its read: supplier now 0.
      await port.setLevels([
        {
          inventory_item_id: read.inventory_item_id,
          quantity: 0,
          create: false,
        },
      ])
      const after = await itemLevel(vid)
      expect(after.reserved).toBe(2)
      expect(after.stocked).toBe(2)
      await inventory.deleteReservationItems([r.id])
    })

    it("B185-05: the outage degrade (lowerLevels) keeps reservations taken meanwhile and never raises a level", async () => {
      const [, b] = [...variantOf.keys()]
      const vid = variantOf.get(b)!
      const inventory = container.resolve(Modules.INVENTORY)
      const port = medusaInventory(container, seed.stock_location_id)
      const { item } = await itemLevel(vid)
      await port.setLevels([
        { inventory_item_id: item, quantity: 4, create: false },
      ])
      // The degrade read 4 with nothing reserved; a checkout reserves 2 before it writes.
      const [r] = await inventory.createReservationItems([
        {
          inventory_item_id: item,
          location_id: seed.stock_location_id,
          quantity: 2,
        },
      ])
      await port.lowerLevels([{ inventory_item_id: item, target: 0 }])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 2, reserved: 2 })
      await inventory.deleteReservationItems([r.id])
      // The level dropped below the target meanwhile: the degrade never raises it.
      await port.setLevels([
        { inventory_item_id: item, quantity: 0, create: false },
      ])
      await port.lowerLevels([{ inventory_item_id: item, target: 1 }])
      expect((await itemLevel(vid)).stocked).toBe(0)
    })

    /** Supplier in stock with 6, the given reservations, then out of stock (AG8-21 clamp). */
    async function clampedWith(
      ext: string,
      quantities: number[],
      lineIds: string[] = []
    ) {
      const vid = variantOf.get(ext)!
      await sync.stock.applyStock(SUP, [obs(ext, { quantity: 6 })], run)
      const { item } = await itemLevel(vid)
      const rows = await container
        .resolve(Modules.INVENTORY)
        .createReservationItems(
          quantities.map((quantity, i) => ({
            inventory_item_id: item,
            location_id: seed.stock_location_id,
            quantity,
            ...(lineIds[i] ? { line_item_id: lineIds[i] } : {}),
          }))
        )
      await sync.stock.applyStock(
        SUP,
        [
          obs(ext, {
            stock_state: "out_of_stock",
            quantity: 0,
            source_sequence: "2",
          }),
        ],
        run
      )
      return { vid, item, rows }
    }

    it("B128-01: releasing a clamped reservation leaves no phantom stock the supplier does not have", async () => {
      const [a] = [...variantOf.keys()]
      const inventory = container.resolve(Modules.INVENTORY)
      const { vid, rows } = await clampedWith(a, [3])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 3, reserved: 3 })
      // The order is cancelled: Medusa deletes its reservations.
      await inventory.deleteReservationItems(rows.map((x) => x.id))
      const released = await itemLevel(vid)
      console.log(
        `B128-01 evidence: after release stocked ${released.stocked} reserved ${released.reserved} (supplier out_of_stock)`
      )
      // The same supplier evidence again is not newer, so the sync alone
      // never corrects the level: 3 phantom units stay sellable.
      await sync.stock.applyStock(
        SUP,
        [
          obs(a, {
            stock_state: "out_of_stock",
            quantity: 0,
            source_sequence: "2",
          }),
        ],
        run
      )
      expect(await itemLevel(vid)).toMatchObject({ stocked: 3, reserved: 0 })
      // The order.canceled reconciliation lowers it to the supplier's stock.
      expect(
        await reconcileReleasedStock(container, [vid, seedVariantId])
      ).toEqual([vid])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 0, reserved: 0 })
      // Idempotent, and never touches a non-supplier variant.
      expect(
        await reconcileReleasedStock(container, [vid, seedVariantId])
      ).toEqual([])
    })

    it("B128-01: release reconciliation keeps units still reserved by other orders and never raises a level", async () => {
      const [a] = [...variantOf.keys()]
      const inventory = container.resolve(Modules.INVENTORY)
      const { vid, rows } = await clampedWith(a, [2, 1])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 3, reserved: 3 })
      await inventory.deleteReservationItems([rows[0].id])
      expect(await reconcileReleasedStock(container, [vid])).toEqual([vid])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 1, reserved: 1 })
      await inventory.deleteReservationItems([rows[1].id])
      // Supplier back in stock: the sync raises the level, release never lowers it.
      await sync.stock.applyStock(
        SUP,
        [
          obs(a, {
            stock_state: "in_stock",
            quantity: 9,
            source_sequence: "3",
          }),
        ],
        run
      )
      expect(await reconcileReleasedStock(container, [vid])).toEqual([])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 9, reserved: 0 })
    })

    it("B135-08 M1: lowering BEFORE the release keeps the clamped units unsellable and ends exact", async () => {
      const [a] = [...variantOf.keys()]
      const inventory = container.resolve(Modules.INVENTORY)
      const { vid, rows } = await clampedWith(
        a,
        [2, 1],
        ["ordli_b13508_cancel", "ordli_b13508_other"]
      )
      expect(await itemLevel(vid)).toMatchObject({ stocked: 3, reserved: 3 })
      // Cancel path, before Medusa deletes the order's reservations.
      expect(
        await reconcileReleasedStock(container, [vid], {
          releasing: ["ordli_b13508_cancel"],
        })
      ).toEqual([vid])
      const during = await itemLevel(vid)
      expect(during).toMatchObject({ stocked: 1, reserved: 3 })
      // Nothing is sellable between the lowering and the release.
      expect(during.stocked - during.reserved).toBeLessThanOrEqual(0)
      await inventory.deleteReservationItems([rows[0].id])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 1, reserved: 1 })
      // The order.canceled layer afterwards is a no-op (replay-safe).
      expect(await reconcileReleasedStock(container, [vid])).toEqual([])
      await inventory.deleteReservationItems([rows[1].id])
    })

    it("B135-08 M1: a refused cancel raises the level back to its reservations, never above", async () => {
      const [a] = [...variantOf.keys()]
      const inventory = container.resolve(Modules.INVENTORY)
      const { vid, rows } = await clampedWith(a, [3], ["ordli_b13508_refused"])
      await reconcileReleasedStock(container, [vid], {
        releasing: ["ordli_b13508_refused"],
      })
      expect(await itemLevel(vid)).toMatchObject({ stocked: 0, reserved: 3 })
      // Medusa refused the cancel: reservations stay, restore the floor.
      expect(await restoreReservedFloor(container, [vid])).toEqual([vid])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 3, reserved: 3 })
      expect(await restoreReservedFloor(container, [vid])).toEqual([])
      await inventory.deleteReservationItems(rows.map((x) => x.id))
      // After a real release the floor restore never adds stock.
      await reconcileReleasedStock(container, [vid])
      expect(await restoreReservedFloor(container, [vid])).toEqual([])
      expect(await itemLevel(vid)).toMatchObject({ stocked: 0, reserved: 0 })
    })

    it("B135-08 M2: the sweep job lowers phantom stock a missed release left behind", async () => {
      const [a] = [...variantOf.keys()]
      const inventory = container.resolve(Modules.INVENTORY)
      const { vid, rows } = await clampedWith(a, [2])
      // Released with no reconciliation (subscriber failed or event lost).
      await inventory.deleteReservationItems(rows.map((x) => x.id))
      expect(await itemLevel(vid)).toMatchObject({ stocked: 2, reserved: 0 })
      expect(await sweep(container)).toEqual({ lowered: 1, failed: 0 })
      expect(await itemLevel(vid)).toMatchObject({ stocked: 0, reserved: 0 })
      expect(await sweep(container)).toEqual({ lowered: 0, failed: 0 })
    })

    /** B157-03: a paid order of one supplier variant, bought and shipped by the supplier. */
    async function supplierShippedOrder(vid: string, n: number) {
      const orders = container.resolve(Modules.ORDER) as any
      const order = await orders.createOrders({
        currency_code: "eur",
        email: `b15703-${n}@example.test`,
        items: [
          { title: "B157-03", quantity: 1, unit_price: 10, variant_id: vid },
        ],
      })
      const full = await orders.retrieveOrder(order.id, {
        relations: ["items"],
      })
      const lineId = full.items[0].id as string
      // completeCart reserves the line under the item lock (as checkout does).
      await container.resolve(Modules.INVENTORY).createReservationItems([
        {
          inventory_item_id: (await itemLevel(vid)).item,
          location_id: seed.stock_location_id,
          quantity: 1,
          line_item_id: lineId,
        },
      ])
      const so = container.resolve(SUPPLIER_ORDER_MODULE) as any
      const store_id = "store_b15703"
      const created = await so.createFromRouting({
        order_id: order.id,
        store_id,
        destination_country: "NL",
        currency: "eur",
        routing: {
          status: "routed",
          groups: [
            {
              supplier_id: SUP,
              lines: [
                {
                  order_line_id: lineId,
                  supplier_variant_ref: `REF-${n}`,
                  quantity: 1,
                  expected_cost_minor: 500,
                  currency: "eur",
                },
              ],
            },
          ],
        },
        order_lines: [{ order_line_id: lineId, variant_id: vid }],
        connectors: { [SUP]: { id: "simulation", kind: "simulation" } },
        actor: { type: "admin", id: "user_b15703" },
      })
      const soId = created.supplier_orders[0].id as string
      const claim = await so.claimSubmission({
        supplier_order_id: soId,
        store_id,
        worker_id: "worker_b15703",
        actor: { type: "system", id: "supplier_order_submit" },
      })
      await so.markSent({
        submission_id: claim.submission.id,
        store_id,
        authorization: { decision: "allow", policy_version: "test-v1" },
        send_lease_ms: 60_000,
      })
      const ack = await new SimulationSupplierOrderConnector().createOrder(
        claim.request,
        { idempotency_key: claim.order.idempotency_key, timeout_ms: 1000 }
      )
      await so.recordSubmissionOutcome({
        submission_id: claim.submission.id,
        store_id,
        outcome: { kind: "accepted", ack },
      })
      const read = await so.getSupplierOrder(soId, store_id)
      expect(read.status).toBe("accepted")
      const ship = (status: string, ref: string) =>
        so.recordShipment({
          supplier_order_id: soId,
          store_id,
          source: "supplier",
          observed_at: new Date().toISOString(),
          external_shipment_ref: ref,
          status,
          items: [{ supplier_order_item_id: read.items[0].id, quantity: 1 }],
        })
      return { order_id: order.id as string, lineId, store_id, ship, soId }
    }

    /** Runs the real subscriber for the events a service call returned. */
    async function deliver(events: any[]) {
      for (const data of events)
        if (
          ([] as string[])
            .concat(shipmentReleaseConfig.event)
            .includes(data.type)
        )
          await supplierShipmentRelease({
            event: { name: data.type, data },
            container,
          } as any)
    }

    it("B157-03 (G2): a supplier parcel consumes the line's reservation; sellable stock stays stable over 3 orders", async () => {
      const [a] = [...variantOf.keys()]
      const vid = variantOf.get(a)!
      // Supplier has 10: the sync writes stocked 10.
      await sync.stock.applyStock(
        SUP,
        [obs(a, { quantity: 10, source_sequence: "b15703" })],
        run
      )
      expect(await itemLevel(vid)).toMatchObject({ stocked: 10, reserved: 0 })
      for (let n = 1; n <= 3; n++) {
        const o = await supplierShippedOrder(vid, n)
        expect(await itemLevel(vid)).toMatchObject({ stocked: 10, reserved: 1 })
        const parcel = await o.ship("in_transit", `B15703-${n}`)
        // Before B157-03 nothing consumed it: reserved grew 1, 2, 3 and
        // sellable stock shrank 9, 8, 7 although the supplier still had 10.
        const before = await itemLevel(vid)
        console.log(
          `B157-03 evidence: order ${n} shipped, before release stocked ${before.stocked} reserved ${before.reserved}`
        )
        expect(before.reserved).toBe(1)
        await deliver(parcel.events)
        const after = await itemLevel(vid)
        expect(after).toMatchObject({ stocked: 10, reserved: 0 })
        expect(after.stocked - after.reserved).toBe(10)
        // Replay of the same parcel event and a second (delivered) event: no-op.
        await deliver(parcel.events)
        const again = await o.ship("in_transit", `B15703-${n}`)
        expect(again.created).toBe(false)
        const consumed = await releaseShippedReservations(
          container,
          o.store_id,
          o.order_id
        )
        expect(consumed).toEqual([])
        expect(await itemLevel(vid)).toMatchObject({ stocked: 10, reserved: 0 })
        const rows = await container
          .resolve(Modules.INVENTORY)
          .listReservationItems({ line_item_id: o.lineId })
        expect(rows).toHaveLength(0)
      }
    })

    it("B157-03: a cancel that already released the reservation leaves the parcel nothing to consume", async () => {
      const [, b] = [...variantOf.keys()]
      const vid = variantOf.get(b)!
      await sync.stock.applyStock(
        SUP,
        [obs(b, { quantity: 4, source_sequence: "b15703c" })],
        run
      )
      const o = await supplierShippedOrder(vid, 9)
      // The order is cancelled first (Medusa deletes its reservations).
      await container
        .resolve(Modules.INVENTORY)
        .deleteReservationItemsByLineItem([o.lineId])
      await reconcileReleasedStock(container, [vid])
      const cancelled = await itemLevel(vid)
      expect(cancelled.reserved).toBe(0)
      const parcel = await o.ship("pending", "B15703-C")
      await deliver(parcel.events)
      expect(await itemLevel(vid)).toEqual(cancelled)
    })

    it("IR-W2-175 M1: a parcel never takes units from our own location; a re-route re-reserves at the supplier location", async () => {
      const [a] = [...variantOf.keys()]
      const vid = variantOf.get(a)!
      await sync.stock.applyStock(
        SUP,
        [obs(a, { quantity: 6, source_sequence: "b15703m1" })],
        run
      )
      const inventory = container.resolve(Modules.INVENTORY) as any
      const { item } = await itemLevel(vid)
      const [own] = await container
        .resolve(Modules.STOCK_LOCATION)
        .createStockLocations([{ name: "b15703-own-warehouse" }])
      await inventory.createInventoryLevels([
        { inventory_item_id: item, location_id: own.id, stocked_quantity: 5 },
      ])
      const ownLevel = async () => {
        const [l] = await inventory.listInventoryLevels({
          inventory_item_id: item,
          location_id: own.id,
        })
        return {
          stocked: Number(l.stocked_quantity),
          reserved: Number(l.reserved_quantity),
        }
      }
      const o = await supplierShippedOrder(vid, 30)
      // Released after a supplier cancel, then re-routed: the re-reserve
      // holds the line at the supplier location, not at our own stock.
      await inventory.deleteReservationItemsByLineItem([o.lineId])
      expect(await reReserveRoutedLines(container, o.store_id, o.soId)).toEqual(
        [o.lineId]
      )
      const [again] = await inventory.listReservationItems({
        line_item_id: o.lineId,
      })
      expect(again.location_id).toBe(seed.stock_location_id)
      // A reservation at our own location (as before the fix): the parcel
      // consumes it but our own stock keeps its 5 units.
      await inventory.deleteReservationItemsByLineItem([o.lineId])
      await inventory.createReservationItems([
        {
          inventory_item_id: item,
          location_id: own.id,
          quantity: 1,
          line_item_id: o.lineId,
        },
      ])
      expect(await ownLevel()).toEqual({ stocked: 5, reserved: 1 })
      const supplierBefore = await itemLevel(vid)
      const parcel = await o.ship("in_transit", "B15703-M1")
      await deliver(parcel.events)
      expect(await ownLevel()).toEqual({ stocked: 5, reserved: 0 })
      expect(await itemLevel(vid)).toEqual(supplierBefore)
    })

    it("price-alert decisions are atomic on the real database (M3)", async () => {
      const [a] = [...variantOf.keys()]
      const svc: any = container.resolve(SUPPLIER_OFFER_MODULE)
      const store = offerStoreFromModule(svc)
      await sync.cost.applyCosts(SUP, [costObs(a, "1000")], {
        run_id: "ssrun_m1",
        complete_snapshot: false,
      })
      await sync.cost.applyCosts(
        SUP,
        [costObs(a, "1600", { source_sequence: "2" })],
        {
          run_id: "ssrun_m2",
          complete_snapshot: false,
        }
      )
      const [alert] = await svc.listSupplierPriceAlerts({
        supplier_id: SUP,
        status: "open",
      })
      expect(alert.pending).toMatchObject({ amount_minor: "1600" })

      // A stale expectation (the offer changed after the read) writes nothing.
      const [offer] = await store.listOffers(SUP, [a])
      await expect(
        store.acknowledge({
          alert: {
            id: alert.id,
            resolution: "accepted",
            acknowledged_at: new Date().toISOString(),
            acknowledged_by: "user_test",
          },
          offer: {
            patch: { id: offer.id, cost_amount_minor: "1600" },
            expect: {
              cost_currency: "EUR",
              cost_amount_minor: "999",
              cost_source_sequence: offer.cost_source_sequence,
              cost_order_at: offer.cost_order_at,
            },
          },
        })
      ).rejects.toMatchObject({ code: "cost_changed" })
      const [still] = await svc.listSupplierPriceAlerts({ id: alert.id })
      expect(still.status).toBe("open")
      expect((await store.listOffers(SUP, [a]))[0].cost_amount_minor).toBe(
        "1000"
      )

      // Two concurrent accepts: exactly one wins, one history row.
      const results = await Promise.allSettled([
        sync.cost.acknowledgeAlert(alert.id, "accept", "user_a"),
        sync.cost.acknowledgeAlert(alert.id, "accept", "user_b"),
      ])
      expect(results.map((r) => r.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ])
      expect(
        (results.find((r) => r.status === "rejected") as PromiseRejectedResult)
          .reason
      ).toMatchObject({
        code: "alert_not_open",
      })
      const accepted = (
        await svc.listSupplierCostHistories({ supplier_id: SUP })
      ).filter((h: any) => h.reason === "accepted")
      expect(accepted).toHaveLength(1)
      expect((await store.listOffers(SUP, [a]))[0]).toMatchObject({
        cost_amount_minor: "1600",
        cost_baseline_amount_minor: "1600",
      })
    })

    it("stock_mass_zero holds are atomic on the real database (B130-08)", async () => {
      const holds = stockHoldStoreFromModule(
        container.resolve(SUPPLIER_OFFER_MODULE) as any
      )
      const sid = "b130-hold"
      const input = (fingerprint: string, run_id: string) => ({
        supplier_id: sid,
        fingerprint,
        run_id,
        previously_in_stock: 20,
        would_zero: 20,
        threshold_bp: 8000,
        min_skus: 10,
      })
      // Two concurrent openers of the same feed: one hold.
      const opened = await Promise.allSettled([
        holds.openHold(input("f1", "r1")),
        holds.openHold(input("f1", "r1")),
      ])
      const ok = opened.filter((r) => r.status === "fulfilled") as any[]
      expect(ok.length).toBeGreaterThan(0)
      const first = ok[0].value.hold
      expect(new Set(ok.map((r) => r.value.hold.id))).toEqual(
        new Set([first.id])
      )
      expect(
        (await holds.listHolds({ supplier_id: sid, take: 10 })).length
      ).toBe(1)
      // A different feed supersedes it; one active hold remains.
      const second = await holds.openHold(input("f2", "r2"))
      expect(second.created).toBe(true)
      expect(await holds.getHold(first.id)).toMatchObject({
        status: "closed",
        resolution: "superseded",
        closed_run_id: "r2",
      })
      expect((await holds.getActiveHold(sid))!.id).toBe(second.hold.id)
      // Two concurrent acknowledgements: exactly one wins.
      const acks = await Promise.allSettled([
        holds.acknowledgeHold(second.hold.id, "user_a", NOW_ISO),
        holds.acknowledgeHold(second.hold.id, "user_b", NOW_ISO),
      ])
      expect(acks.map((r) => r.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ])
      expect(
        (acks.find((r) => r.status === "rejected") as PromiseRejectedResult)
          .reason
      ).toMatchObject({ code: "hold_not_open" })
      await holds.closeHold(second.hold.id, "applied_after_ack", "r3")
      await holds.closeHold(second.hold.id, "superseded", "r4") // no-op
      expect(await holds.getHold(second.hold.id)).toMatchObject({
        status: "closed",
        resolution: "applied_after_ack",
        closed_run_id: "r3",
      })
      expect(await holds.getActiveHold(sid)).toBeNull()
    })

    it("a failing write rolls back the whole decision or commit, and a later accept completes (M3)", async () => {
      const [a] = [...variantOf.keys()]
      const svc: any = container.resolve(SUPPLIER_OFFER_MODULE)
      const store = offerStoreFromModule(svc)
      await sync.cost.applyCosts(SUP, [costObs(a, "1000")], {
        run_id: "ssrun_r1",
        complete_snapshot: false,
      })
      await sync.cost.applyCosts(
        SUP,
        [costObs(a, "1600", { source_sequence: "2" })],
        { run_id: "ssrun_r2", complete_snapshot: false }
      )
      const [alert] = await svc.listSupplierPriceAlerts({
        supplier_id: SUP,
        status: "open",
      })
      const historyCount = async () =>
        (await svc.listSupplierCostHistories({ supplier_id: SUP })).length
      const alertCount = async () =>
        (await svc.listSupplierPriceAlerts({ supplier_id: SUP })).length
      const before = {
        history: await historyCount(),
        alerts: await alertCount(),
      }

      // Accept: the last write (the alert update) fails after the offer and
      // history writes; nothing of the decision may remain.
      const failAlert = jest
        .spyOn(svc, "updateSupplierPriceAlerts")
        .mockRejectedValueOnce(new Error("forced failure"))
      await expect(
        sync.cost.acknowledgeAlert(alert.id, "accept", "user_a")
      ).rejects.toThrow("forced failure")
      failAlert.mockRestore()
      expect(await historyCount()).toBe(before.history)
      expect((await store.listOffers(SUP, [a]))[0].cost_amount_minor).toBe(
        "1000"
      )
      const [still] = await svc.listSupplierPriceAlerts({ id: alert.id })
      expect(still.status).toBe("open")

      // Run commit: alert creation fails after the offer and history writes.
      const [offer] = await store.listOffers(SUP, [a])
      const failCreate = jest
        .spyOn(svc, "createSupplierPriceAlerts")
        .mockRejectedValueOnce(new Error("forced failure"))
      await expect(
        store.commit({
          offers: [{ id: offer.id, cost_status: "stale" } as any],
          history: [
            {
              offer_id: offer.id,
              supplier_id: SUP,
              external_variant_id: a,
              old_currency: "EUR",
              old_amount_minor: "1000",
              new_currency: "EUR",
              new_amount_minor: "1700",
              change_bp: "7000",
              cost_includes_vat: false,
              source_updated_at: null,
              source_sequence: "3",
              run_id: "ssrun_r3",
              reason: "run",
            } as any,
          ],
          alerts_create: [
            {
              offer_id: offer.id,
              supplier_id: SUP,
              external_variant_id: a,
              variant_id: offer.variant_id,
              type: "cost_stale",
              run_id: "ssrun_r3",
            } as any,
          ],
          alerts_update: [],
        })
      ).rejects.toThrow("forced failure")
      failCreate.mockRestore()
      expect(await historyCount()).toBe(before.history)
      expect(await alertCount()).toBe(before.alerts)
      expect((await store.listOffers(SUP, [a]))[0].cost_status).toBe(
        offer.cost_status
      )

      // Without the forced failure the accept completes.
      await sync.cost.acknowledgeAlert(alert.id, "accept", "user_a")
      expect(await historyCount()).toBe(before.history + 1)
      const [done] = await svc.listSupplierPriceAlerts({ id: alert.id })
      expect(done).toMatchObject({
        status: "acknowledged",
        resolution: "accepted",
      })
      expect((await store.listOffers(SUP, [a]))[0].cost_amount_minor).toBe(
        "1600"
      )
    })

    it("an operator product `<supplier id>:x` is not touched by stock or cost sync (M4)", async () => {
      const before = await catalogueSnapshot()
      const levelBefore = await level(operatorVariantId)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const prices = async () =>
        JSON.stringify(
          (
            await query.graph({
              entity: "product_variant",
              fields: [
                "price_set.prices.amount",
                "price_set.prices.currency_code",
              ],
              filters: { id: operatorVariantId },
            })
          ).data
        )
      const pricesBefore = await prices()
      const s = await sync.stock.applyStock(
        SUP,
        [obs("OP-1", { quantity: 42 })],
        run
      )
      const c = await sync.cost.applyCosts(SUP, [costObs("OP-1", "999")], {
        run_id: "ssrun_op",
        complete_snapshot: false,
      })
      for (const r of [s, c])
        expect(r).toEqual([
          {
            external_variant_id: "OP-1",
            outcome: "rejected",
            code: "not_owned",
          },
        ])
      expect(await level(operatorVariantId)).toBe(levelBefore)
      expect(await prices()).toBe(pricesBefore)
      expect(await catalogueSnapshot()).toBe(before)
      const svc: any = container.resolve(SUPPLIER_OFFER_MODULE)
      expect(
        await svc.listSupplierOffers({ external_variant_id: "OP-1" })
      ).toEqual([])
    })
  },
})
