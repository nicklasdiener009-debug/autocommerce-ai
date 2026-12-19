import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  createInventoryLevelsWorkflow,
  updateInventoryLevelsWorkflow,
} from "@medusajs/medusa/core-flows"
import { SUPPLIER_OFFER_MODULE } from "../../../modules/supplier-offer"
import type SupplierOfferModuleService from "../../../modules/supplier-offer/service"
import { ACK_CONFLICT } from "../../../modules/supplier-offer/service"
import { DEFAULT_TARGETS } from "../../../modules/catalogue-import/lib/state"
import type { SafeLogger } from "../contract"
import { createCostSync, type CostSyncService } from "./cost"
import { createStockSync } from "./stock"
import {
  loweredLevel,
  SyncError,
  type AlertRow,
  type InventoryPort,
  type InventoryVariant,
  type OfferRow,
  type OfferStore,
  type StockHoldRow,
  type StockHoldStore,
  type SupplierLookup,
  type VariantLinkLookup,
} from "./ports"

/**
 * Production adapters: module `supplier_offer` as the `OfferStore`, Medusa
 * inventory at the catalogue import stock location as the `InventoryPort`,
 * and the registry (`supplier`, AG-004-02) and `supplier_catalogue`
 * (AG-004-04) services as lookups. Inventory levels are written only
 * through Medusa's standard inventory workflows.
 */

const OFFER_DATES = [
  "stock_source_updated_at",
  "stock_order_at",
  "stock_observed_at",
  "stock_level_order_at",
  "cost_source_updated_at",
  "cost_order_at",
  "cost_observed_at",
] as const

const iso = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : new Date(v as string | Date).toISOString()

function toDates<T extends Record<string, unknown>>(
  row: T,
  keys: readonly string[]
): T {
  const out: Record<string, unknown> = { ...row }
  for (const k of keys) {
    if (typeof out[k] === "string") out[k] = new Date(out[k] as string)
  }
  return out as T
}

export function offerFromDb(r: any): OfferRow {
  const o = { ...r } as any
  for (const k of OFFER_DATES) o[k] = iso(r[k])
  o.stock_quantity =
    r.stock_quantity === null || r.stock_quantity === undefined
      ? null
      : Number(r.stock_quantity)
  o.stock_stale = Boolean(r.stock_stale)
  delete o.created_at
  delete o.updated_at
  delete o.deleted_at
  return o as OfferRow
}

function alertFromDb(r: any): AlertRow {
  const a = { ...r } as any
  a.acknowledged_at = iso(r.acknowledged_at)
  delete a.created_at
  delete a.updated_at
  delete a.deleted_at
  return a as AlertRow
}

/** Maps the module's conflict errors to `SyncError` codes. */
function conflict(e: unknown): SyncError | null {
  const msg = String((e as Error)?.message ?? "")
  for (const code of Object.values(ACK_CONFLICT)) {
    if (msg === code || msg.endsWith(code)) return new SyncError(code, code)
  }
  return null
}

const isUniqueViolation = (e: unknown) =>
  /unique|duplicate|already exists/i.test(String((e as Error)?.message ?? e))

export function offerStoreFromModule(
  svc: SupplierOfferModuleService
): OfferStore {
  const all = { take: null } as any
  return {
    async listOffers(supplierId, ids) {
      const filter: any = { supplier_id: supplierId }
      if (ids) {
        if (!ids.length) return []
        filter.external_variant_id = ids
      }
      return (await svc.listSupplierOffers(filter, all)).map(offerFromDb)
    },
    async listObservedBefore(supplierId, domain, before) {
      const field =
        domain === "stock" ? "stock_observed_at" : "cost_observed_at"
      const rows = await svc.listSupplierOffers(
        { supplier_id: supplierId, [field]: { $lt: new Date(before) } } as any,
        all
      )
      return rows.map(offerFromDb)
    },
    async maxOrderAt(supplierId, domain) {
      const field = domain === "stock" ? "stock_order_at" : "cost_order_at"
      const [row] = await svc.listSupplierOffers(
        { supplier_id: supplierId, [field]: { $ne: null } } as any,
        { take: 1, order: { [field]: "DESC" } } as any
      )
      return row ? iso((row as any)[field]) : null
    },
    async ensureOffers(identities) {
      if (!identities.length) return []
      const supplierId = identities[0].supplier_id
      const ids = identities.map((i) => i.external_variant_id)
      const existing = new Map(
        (
          await svc.listSupplierOffers(
            { supplier_id: supplierId, external_variant_id: ids } as any,
            all
          )
        ).map((o: any) => [o.external_variant_id, o])
      )
      const missing = identities.filter(
        (i) => !existing.has(i.external_variant_id)
      )
      const relinked = identities.filter((i) => {
        const o: any = existing.get(i.external_variant_id)
        return (
          o && (o.variant_id !== i.variant_id || o.product_id !== i.product_id)
        )
      })
      for (const i of missing) {
        try {
          await svc.createSupplierOffers(i as any)
        } catch (e) {
          // A concurrent stock and cost run may create the same offer.
          if (!isUniqueViolation(e)) throw e
        }
      }
      if (relinked.length) {
        await svc.updateSupplierOffers(
          relinked.map((i) => ({
            id: (existing.get(i.external_variant_id) as any).id,
            variant_id: i.variant_id,
            product_id: i.product_id,
          })) as any
        )
      }
      return (
        await svc.listSupplierOffers(
          { supplier_id: supplierId, external_variant_id: ids } as any,
          all
        )
      ).map(offerFromDb)
    },
    async listOpenAlerts(offerIds) {
      if (!offerIds.length) return []
      return (
        await svc.listSupplierPriceAlerts(
          { offer_id: offerIds, status: "open" } as any,
          all
        )
      ).map(alertFromDb)
    },
    async getAlert(id) {
      const [row] = await svc.listSupplierPriceAlerts(
        { id } as any,
        { take: 1 } as any
      )
      return row ? alertFromDb(row) : null
    },
    async acknowledge(w) {
      try {
        await svc.acknowledgeAlertAtomic({
          alert: {
            ...w.alert,
            acknowledged_at: new Date(w.alert.acknowledged_at),
          },
          offer: w.offer && {
            patch: toDates(w.offer.patch, OFFER_DATES) as any,
            expect: w.offer.expect,
          },
          history: w.history && toDates(w.history, ["source_updated_at"]),
        })
      } catch (e) {
        throw conflict(e) ?? e
      }
    },
    async commit(c) {
      await svc.commitOfferChanges({
        offers: c.offers.map((o) => toDates(o, OFFER_DATES)),
        history: c.history.map((h) => toDates(h, ["source_updated_at"])),
        alerts_create: c.alerts_create as any,
        alerts_update: c.alerts_update.map((a) =>
          toDates(a, ["acknowledged_at"])
        ),
      })
    },
  }
}

function holdFromDb(r: any): StockHoldRow {
  return {
    id: r.id,
    supplier_id: r.supplier_id,
    status: r.status,
    resolution: r.resolution ?? null,
    fingerprint: r.fingerprint,
    run_id: r.run_id,
    previously_in_stock: Number(r.previously_in_stock),
    would_zero: Number(r.would_zero),
    threshold_bp: Number(r.threshold_bp),
    min_skus: Number(r.min_skus),
    acknowledged_at: iso(r.acknowledged_at),
    acknowledged_by: r.acknowledged_by ?? null,
    closed_run_id: r.closed_run_id ?? null,
  }
}

/** Held stock feeds of module `supplier_offer` as the `StockHoldStore` (B130-08). */
export function stockHoldStoreFromModule(
  svc: SupplierOfferModuleService
): StockHoldStore {
  const getActiveHold = async (supplierId: string) => {
    const [row] = await svc.listSupplierStockHolds(
      { supplier_id: supplierId, status: ["open", "acknowledged"] } as any,
      { take: 1 } as any
    )
    return row ? holdFromDb(row) : null
  }
  const getHold = async (id: string) => {
    const [row] = await svc.listSupplierStockHolds(
      { id } as any,
      { take: 1 } as any
    )
    return row ? holdFromDb(row) : null
  }
  return {
    getActiveHold,
    getHold,
    async openHold(input) {
      try {
        const r = await svc.openStockHold(input)
        return { hold: holdFromDb(r.hold), created: r.created }
      } catch (e) {
        // A concurrent opener won the partial unique index: use its hold.
        if (!isUniqueViolation(e)) throw e
        const active = await getActiveHold(input.supplier_id)
        if (!active) throw e
        return { hold: active, created: false }
      }
    },
    async closeHold(id, resolution, runId) {
      await svc.closeStockHold(id, resolution, runId)
    },
    async acknowledgeHold(id, actor, at) {
      try {
        await svc.acknowledgeStockHold(id, actor, new Date(at))
      } catch (e) {
        throw conflict(e) ?? e
      }
      const hold = await getHold(id)
      if (!hold) throw new SyncError("hold_not_found", "stock hold not found")
      return hold
    },
    async listHolds(f) {
      const filter: Record<string, unknown> = {}
      if (f.supplier_id) filter.supplier_id = f.supplier_id
      if (f.status) filter.status = f.status
      return (
        await svc.listSupplierStockHolds(
          filter as any,
          {
            take: f.take,
            order: { created_at: "DESC" },
          } as any
        )
      ).map(holdFromDb)
    },
  }
}

/** Name of the stock location the catalogue importer uses (one source of truth). */
export function stockLocationName(
  env: NodeJS.ProcessEnv = process.env
): string {
  return env.CATALOGUE_IMPORT_STOCK_LOCATION || DEFAULT_TARGETS.stockLocation
}

export async function resolveStockLocationId(
  container: MedusaContainer,
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  const [location] = await container
    .resolve(Modules.STOCK_LOCATION)
    .listStockLocations({ name: stockLocationName(env) })
  if (!location)
    throw new SyncError(
      "stock_location_missing",
      "import stock location not found"
    )
  return location.id
}

export function medusaInventory(
  container: MedusaContainer,
  locationId: string
): InventoryPort {
  return {
    async loadVariants(variantIds) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: [
          "id",
          "product.external_id",
          "inventory_items.inventory_item_id",
        ],
        filters: { id: variantIds },
      })
      const itemIds = (data as any[]).flatMap((v) =>
        (v.inventory_items ?? []).map((i: any) => i.inventory_item_id as string)
      )
      const levels = itemIds.length
        ? await container
            .resolve(Modules.INVENTORY)
            .listInventoryLevels(
              { inventory_item_id: itemIds, location_id: locationId },
              { take: null }
            )
        : []
      const have = new Map(
        levels.map((l) => [l.inventory_item_id, Number(l.stocked_quantity)])
      )
      const reserved = new Map(
        levels.map((l) => [
          l.inventory_item_id,
          Number(l.reserved_quantity ?? 0),
        ])
      )
      const out = new Map<string, InventoryVariant>()
      for (const v of data as any[]) {
        out.set(v.id, {
          variant_id: v.id,
          product_external_id: v.product?.external_id ?? null,
          items: (v.inventory_items ?? []).map((i: any) => ({
            inventory_item_id: i.inventory_item_id,
            level: have.has(i.inventory_item_id)
              ? have.get(i.inventory_item_id)!
              : null,
            reserved: reserved.get(i.inventory_item_id) ?? 0,
          })),
        })
      }
      return out
    },
    async setLevels(writes) {
      const create = writes.filter((w) => w.create)
      const update = writes.filter((w) => !w.create)
      if (create.length) {
        await createInventoryLevelsWorkflow(container).run({
          input: {
            inventory_levels: create.map((w) => ({
              location_id: locationId,
              inventory_item_id: w.inventory_item_id,
              stocked_quantity: w.quantity,
            })),
          },
        })
      }
      if (update.length) {
        await updateInventoryLevelsWorkflow(container).run({
          input: {
            updates: update.map((w) => ({
              location_id: locationId,
              inventory_item_id: w.inventory_item_id,
              stocked_quantity: w.quantity,
            })),
          },
        })
      }
    },
    async lowerLevels(lowers) {
      if (!lowers.length) return
      const ids = [...new Set(lowers.map((l) => l.inventory_item_id))]
      const inventory = container.resolve(Modules.INVENTORY)
      const locking = container.resolve(Modules.LOCKING) as any
      // Same keys (the bare inventory item ids) that Medusa's reserve, adjust
      // and fulfilment steps lock: level and reserved cannot move while we
      // read them again and write (IR-W2-217 L2).
      await locking.execute(ids, async () => {
        const levels = await inventory.listInventoryLevels(
          { inventory_item_id: ids, location_id: locationId },
          { take: null }
        )
        const byItem = new Map(levels.map((l) => [l.inventory_item_id, l]))
        const updates: {
          location_id: string
          inventory_item_id: string
          stocked_quantity: number
        }[] = []
        for (const l of lowers) {
          const lvl = byItem.get(l.inventory_item_id)
          if (!lvl) continue // no level: nothing to lower
          const q = loweredLevel(
            Number(lvl.stocked_quantity),
            Number(lvl.reserved_quantity ?? 0),
            l.target
          )
          if (q === null) continue
          updates.push({
            location_id: locationId,
            inventory_item_id: l.inventory_item_id,
            stocked_quantity: q,
          })
        }
        if (updates.length)
          await updateInventoryLevelsWorkflow(container).run({
            input: { updates },
          })
      })
    },
  }
}

/** Registry module key of AG-004-02 and identity module key of AG-004-04. */
export const SUPPLIER_REGISTRY_MODULE = "supplier"
export const SUPPLIER_CATALOGUE_MODULE = "supplier_catalogue"

/** The registry's `getSupplier`, with "not found" as null. */
export function supplierLookupFrom(registry: {
  getSupplier(id: string): Promise<any>
}): SupplierLookup {
  return {
    async getSupplier(id) {
      try {
        return (await registry.getSupplier(id)) ?? null
      } catch (e) {
        if ((e as MedusaError)?.type === MedusaError.Types.NOT_FOUND)
          return null
        throw e
      }
    },
  }
}

export type SupplierSyncServices = {
  stock: ReturnType<typeof createStockSync>
  cost: CostSyncService
}

/**
 * Builds the stock and cost services from the container. `overrides` lets
 * the orchestrator (or a test) pass lookups before the registry and
 * identity modules are registered.
 */
export async function supplierSyncServices(
  container: MedusaContainer,
  overrides: {
    suppliers?: SupplierLookup
    links?: VariantLinkLookup
    logger?: SafeLogger
  } = {}
): Promise<SupplierSyncServices> {
  const store = offerStoreFromModule(container.resolve(SUPPLIER_OFFER_MODULE))
  const suppliers =
    overrides.suppliers ??
    supplierLookupFrom(container.resolve(SUPPLIER_REGISTRY_MODULE))
  const links =
    overrides.links ??
    (container.resolve(SUPPLIER_CATALOGUE_MODULE) as VariantLinkLookup)
  const inventory = medusaInventory(
    container,
    await resolveStockLocationId(container)
  )
  const deps = { store, suppliers, links, logger: overrides.logger }
  return {
    stock: createStockSync({
      ...deps,
      inventory,
      holds: stockHoldStoreFromModule(container.resolve(SUPPLIER_OFFER_MODULE)),
    }),
    cost: createCostSync({ ...deps, owners: inventory }),
  }
}
