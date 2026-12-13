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
import { createStockSync, targetLevel } from "./stock"
import {
  SyncError,
  ownedBySupplier,
  type AlertRow,
  type InventoryPort,
  type InventoryVariant,
  type OfferRow,
  type OfferStore,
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
        await writeLevelsUnderLock(
          container,
          locationId,
          update.map((w) => ({
            inventory_item_id: w.inventory_item_id,
            quantity: w.quantity,
          }))
        )
      }
    },
  }
}

/**
 * B128-01: writes stocked levels under Medusa's per-inventory-item lock (the
 * key `reserveInventoryStep` and `adjustInventoryLevelsStep` hold) and
 * re-reads the reserved quantity inside it, so a reservation that a checkout
 * took after the sync read its levels can never end up above stocked
 * (AG8-21 clamp without the stale read). `onlyLower` skips any write that
 * would raise the level (release reconciliation never adds stock).
 * Returns the writes actually made.
 */
export async function writeLevelsUnderLock(
  container: MedusaContainer,
  locationId: string,
  writes: { inventory_item_id: string; quantity: number }[],
  opts: { onlyLower?: boolean } = {}
): Promise<{ inventory_item_id: string; quantity: number }[]> {
  if (!writes.length) return []
  const keys = [...new Set(writes.map((w) => w.inventory_item_id))]
  const inventory = container.resolve(Modules.INVENTORY)
  const locking = container.resolve(Modules.LOCKING)
  return await locking.execute(keys, async () => {
    const levels = await inventory.listInventoryLevels(
      { inventory_item_id: keys, location_id: locationId },
      { take: null }
    )
    const now = new Map(
      levels.map((l) => [
        l.inventory_item_id,
        {
          stocked: Number(l.stocked_quantity),
          reserved: Number(l.reserved_quantity ?? 0),
        },
      ])
    )
    const updates: { inventory_item_id: string; quantity: number }[] = []
    for (const w of writes) {
      const cur = now.get(w.inventory_item_id)
      const quantity = Math.max(w.quantity, cur?.reserved ?? 0)
      if (cur && quantity === cur.stocked) continue
      if (opts.onlyLower && (!cur || quantity > cur.stocked)) continue
      updates.push({ inventory_item_id: w.inventory_item_id, quantity })
    }
    if (updates.length) {
      await updateInventoryLevelsWorkflow(container).run({
        input: {
          updates: updates.map((u) => ({
            location_id: locationId,
            inventory_item_id: u.inventory_item_id,
            stocked_quantity: u.quantity,
          })),
        },
      })
    }
    return updates
  })
}

/**
 * B128-01: after reservations are released (order cancelled), lowers the
 * level of supplier-owned variants back to what the stored supplier stock
 * asks for. The AG8-21 clamp raised stocked to the reserved quantity; without
 * this the released units would stay sellable although the supplier has none
 * (a phantom unit until a newer stock observation arrives). Only lowers,
 * never below the remaining reservations. Returns the variant IDs changed.
 */
export async function reconcileReleasedStock(
  container: MedusaContainer,
  variantIds: string[]
): Promise<string[]> {
  const ids = [...new Set(variantIds.filter(Boolean))]
  if (!ids.length) return []
  const offers = await (
    container.resolve(SUPPLIER_OFFER_MODULE) as SupplierOfferModuleService
  ).listSupplierOffers({ variant_id: ids } as any, { take: null } as any)
  if (!offers.length) return []
  const locationId = await resolveStockLocationId(container)
  const variants = await medusaInventory(container, locationId).loadVariants(
    offers.map((o: any) => o.variant_id)
  )
  const writes: { inventory_item_id: string; quantity: number }[] = []
  const variantOfItem = new Map<string, string>()
  for (const o of offers as any[]) {
    const v = variants.get(o.variant_id)
    if (!v || !o.stock_state) continue
    if (!ownedBySupplier(o.supplier_id, v.product_external_id)) continue
    for (const item of v.items) {
      if (item.level === null) continue
      const target = targetLevel(o.stock_state, o.stock_quantity, item.level)
      if (target === null || target >= item.level) continue
      writes.push({ inventory_item_id: item.inventory_item_id, quantity: target })
      variantOfItem.set(item.inventory_item_id, o.variant_id)
    }
  }
  const done = await writeLevelsUnderLock(container, locationId, writes, {
    onlyLower: true,
  })
  return [...new Set(done.map((d) => variantOfItem.get(d.inventory_item_id)!))]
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
    stock: createStockSync({ ...deps, inventory }),
    cost: createCostSync({ ...deps, owners: inventory }),
  }
}
