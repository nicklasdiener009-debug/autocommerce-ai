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
    async lowerLevels(lowers) {
      // Medusa's per inventory item lock, current level and reserved re-read
      // inside it, max(target, reserved), never raised (IR-W2-217 L2).
      await writeLevelsUnderLock(
        container,
        locationId,
        lowers.map((l) => ({
          inventory_item_id: l.inventory_item_id,
          quantity: l.target,
        })),
        { mode: "lower" }
      )
    },
  }
}

/**
 * B128-01: writes stocked levels under Medusa's per-inventory-item lock (the
 * key `reserveInventoryStep` and `deleteReservationsByLineItemsStep` hold) and
 * re-reads the reserved quantity inside it, so a reservation that a checkout
 * took after the sync read its levels can never end up above stocked
 * (AG8-21 clamp without the stale read). Returns the writes actually made.
 *
 * Modes (B135-08):
 * - "set" (sync): stocked = max(target, reserved).
 * - "lower" (release reconciliation): as "set" but never raises a level.
 * - "floor": only raises a level that is below its reservations, up to the
 *   reserved quantity (never above it, so it never makes a unit sellable).
 *
 * `releasing` (line item ids, B135-08 M1): the reservations of these lines
 * are about to be released (order cancel). They are read inside the lock and
 * left out of the floor, so the level is lowered BEFORE the release: until
 * Medusa deletes them, stocked < reserved and the units cannot be sold, and
 * afterwards the level is exactly right. Lowers only.
 */
export async function writeLevelsUnderLock(
  container: MedusaContainer,
  locationId: string,
  writes: { inventory_item_id: string; quantity: number }[],
  opts: {
    onlyLower?: boolean
    mode?: "set" | "lower" | "floor"
    releasing?: string[]
  } = {}
): Promise<{ inventory_item_id: string; quantity: number }[]> {
  if (!writes.length) return []
  const mode = opts.mode ?? (opts.onlyLower ? "lower" : "set")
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
    const leaving = new Map<string, number>()
    if (opts.releasing?.length) {
      const rows = await inventory.listReservationItems(
        {
          line_item_id: opts.releasing,
          inventory_item_id: keys,
          location_id: locationId,
        } as any,
        { take: null } as any
      )
      for (const r of rows as any[]) {
        leaving.set(
          r.inventory_item_id,
          (leaving.get(r.inventory_item_id) ?? 0) + Number(r.quantity ?? 0)
        )
      }
    }
    const updates: { inventory_item_id: string; quantity: number }[] = []
    for (const w of writes) {
      const cur = now.get(w.inventory_item_id)
      if (!cur && mode !== "set") continue
      const reserved = Math.max(
        0,
        (cur?.reserved ?? 0) - (leaving.get(w.inventory_item_id) ?? 0)
      )
      const quantity =
        mode === "floor" ? (cur?.reserved ?? 0) : Math.max(w.quantity, reserved)
      if (cur && quantity === cur.stocked) continue
      if (mode === "lower" && cur && quantity > cur.stocked) continue
      if (mode === "floor" && cur && quantity <= cur.stocked) continue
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
 * The supplier-owned inventory items of these variants with the level the
 * stored supplier stock asks for (B128-01). Variants without an offer, not
 * owned by the supplier or with an unknown target are left out.
 */
async function supplierTargets(
  container: MedusaContainer,
  variantIds: string[]
): Promise<{
  locationId: string
  writes: { inventory_item_id: string; quantity: number }[]
  variantOfItem: Map<string, string>
}> {
  const ids = [...new Set(variantIds.filter(Boolean))]
  const variantOfItem = new Map<string, string>()
  const writes: { inventory_item_id: string; quantity: number }[] = []
  if (!ids.length) return { locationId: "", writes, variantOfItem }
  const offers = await (
    container.resolve(SUPPLIER_OFFER_MODULE) as SupplierOfferModuleService
  ).listSupplierOffers({ variant_id: ids } as any, { take: null } as any)
  if (!offers.length) return { locationId: "", writes, variantOfItem }
  const locationId = await resolveStockLocationId(container)
  const variants = await medusaInventory(container, locationId).loadVariants(
    offers.map((o: any) => o.variant_id)
  )
  for (const o of offers as any[]) {
    const v = variants.get(o.variant_id)
    if (!v || !o.stock_state) continue
    if (!ownedBySupplier(o.supplier_id, v.product_external_id)) continue
    for (const item of v.items) {
      if (item.level === null) continue
      const target = targetLevel(o.stock_state, o.stock_quantity, item.level)
      if (target === null) continue
      writes.push({
        inventory_item_id: item.inventory_item_id,
        quantity: target,
      })
      variantOfItem.set(item.inventory_item_id, o.variant_id)
    }
  }
  return { locationId, writes, variantOfItem }
}

/**
 * B128-01: after reservations are released (order cancelled, order edit,
 * B135-08 backstop job), lowers the level of supplier-owned variants back to
 * what the stored supplier stock asks for. The AG8-21 clamp raised stocked to
 * the reserved quantity; without this the released units would stay sellable
 * although the supplier has none. Only lowers, never below the remaining
 * reservations. With `releasing` (line item ids whose reservations are about
 * to be released) it runs BEFORE the release (B135-08 M1). Idempotent: a
 * replay finds nothing to lower. Returns the variant IDs changed.
 */
export async function reconcileReleasedStock(
  container: MedusaContainer,
  variantIds: string[],
  opts: { releasing?: string[] } = {}
): Promise<string[]> {
  const { locationId, writes, variantOfItem } = await supplierTargets(
    container,
    variantIds
  )
  const done = await writeLevelsUnderLock(container, locationId, writes, {
    mode: "lower",
    releasing: opts.releasing,
  })
  return [...new Set(done.map((d) => variantOfItem.get(d.inventory_item_id)!))]
}

/**
 * B135-08: after a cancel that was pre-lowered (`releasing`) but then did not
 * happen (Medusa refused it), raises any supplier-owned level that is below
 * its reservations back to the reserved quantity. Never above it, so no unit
 * becomes sellable; a no-op after a successful cancel. Returns variant IDs.
 */
export async function restoreReservedFloor(
  container: MedusaContainer,
  variantIds: string[]
): Promise<string[]> {
  const { locationId, writes, variantOfItem } = await supplierTargets(
    container,
    variantIds
  )
  const done = await writeLevelsUnderLock(container, locationId, writes, {
    mode: "floor",
  })
  return [...new Set(done.map((d) => variantOfItem.get(d.inventory_item_id)!))]
}

/**
 * B157-03: consumes reservations by goods that left (a supplier parcel; no
 * Medusa fulfilment exists for it). Under the inventory items' lock (the key
 * Medusa's reservation steps hold) the reservations are read again and
 * `plan` decides what each one is lowered to, so a replay or a concurrent
 * cancel sees the current state and plans nothing. The level is written
 * BEFORE the reservations (as B135-08 M1), only at the supplier's stock
 * location: a supplier-owned item with a known target is lowered to
 * max(target, remaining reserved), never raised; any other item loses the
 * consumed units (stocked - consumed, never below the remaining
 * reservations), as a Medusa fulfilment does. A reservation at another
 * location (own stock) is consumed without touching stocked (IR-W2-175 M1). Then each planned
 * reservation is lowered, or deleted at 0. Returns the consumptions made.
 */
export async function consumeReservations<
  C extends {
    reservation_id: string
    inventory_item_id: string
    location_id: string
    from: number
    to: number
  },
>(
  container: MedusaContainer,
  input: {
    line_item_ids: string[]
    variantIds: string[]
    plan: (
      rows: {
        id: string
        line_item_id: string | null
        inventory_item_id: string
        location_id: string
        quantity: number
      }[]
    ) => C[]
  }
): Promise<C[]> {
  if (!input.line_item_ids.length) return []
  const inventory = container.resolve(Modules.INVENTORY) as any
  const read = async () =>
    (
      (await inventory.listReservationItems(
        { line_item_id: input.line_item_ids },
        { take: null }
      )) as any[]
    ).map((r) => ({
      id: r.id as string,
      line_item_id: (r.line_item_id ?? null) as string | null,
      inventory_item_id: r.inventory_item_id as string,
      location_id: r.location_id as string,
      quantity: Number(r.quantity),
    }))
  const first = await read()
  if (!input.plan(first).length) return []
  const keys = [...new Set(first.map((r) => r.inventory_item_id))]
  const { writes } = await supplierTargets(container, input.variantIds)
  // IR-W2-175 M1: a supplier parcel only takes goods from the supplier's
  // stock location; elsewhere (own stock, e.g. a re-route re-reserve) the
  // reservation is consumed but stocked is left as it is.
  const locationId = await resolveStockLocationId(container).catch(() => null)
  const target = new Map(writes.map((w) => [w.inventory_item_id, w.quantity]))
  return await (container.resolve(Modules.LOCKING) as any).execute(
    keys,
    async () => {
      const plan = input.plan(await read())
      if (!plan.length) return []
      const consumed = new Map<string, number>()
      for (const c of plan) {
        const k = `${c.inventory_item_id}\u0000${c.location_id}`
        consumed.set(k, (consumed.get(k) ?? 0) + (c.from - c.to))
      }
      const levels = (await inventory.listInventoryLevels(
        {
          inventory_item_id: [...new Set(plan.map((c) => c.inventory_item_id))],
        },
        { take: null }
      )) as any[]
      const updates: {
        location_id: string
        inventory_item_id: string
        stocked_quantity: number
      }[] = []
      for (const l of levels) {
        const used = consumed.get(
          `${l.inventory_item_id}\u0000${l.location_id}`
        )
        if (!used || l.location_id !== locationId) continue
        const stocked = Number(l.stocked_quantity)
        const reserved = Math.max(0, Number(l.reserved_quantity ?? 0) - used)
        const t = target.get(l.inventory_item_id)
        const next =
          t !== undefined
            ? Math.min(stocked, Math.max(t, reserved))
            : Math.max(reserved, stocked - used)
        if (next !== stocked)
          updates.push({
            location_id: l.location_id,
            inventory_item_id: l.inventory_item_id,
            stocked_quantity: next,
          })
      }
      if (updates.length)
        await updateInventoryLevelsWorkflow(container).run({
          input: { updates },
        })
      const gone = plan.filter((c) => c.to === 0).map((c) => c.reservation_id)
      const lowered = plan
        .filter((c) => c.to > 0)
        .map((c) => ({ id: c.reservation_id, quantity: c.to }))
      if (lowered.length) await inventory.updateReservationItems(lowered)
      if (gone.length) await inventory.deleteReservationItems(gone)
      return plan
    }
  )
}

/** The variant ids and line item ids of an order (B135-08). */
export async function orderLines(
  container: MedusaContainer,
  orderId: string
): Promise<{ variantIds: string[]; lineItemIds: string[] }> {
  const { data } = await (
    container.resolve(ContainerRegistrationKeys.QUERY) as any
  ).graph({
    entity: "order",
    fields: ["items.id", "items.variant_id"],
    filters: { id: orderId },
  })
  const items = ((data?.[0] as any)?.items ?? []) as any[]
  return {
    variantIds: items
      .map((i) => i?.variant_id)
      .filter((v): v is string => typeof v === "string"),
    lineItemIds: items
      .map((i) => i?.id)
      .filter((v): v is string => typeof v === "string"),
  }
}

/** Every variant with a supplier offer, for the backstop job (B135-08 M2). */
export async function supplierOfferVariantIds(
  container: MedusaContainer
): Promise<string[]> {
  const offers = await (
    container.resolve(SUPPLIER_OFFER_MODULE) as SupplierOfferModuleService
  ).listSupplierOffers({} as any, { take: null, select: ["variant_id"] } as any)
  return [
    ...new Set(
      (offers as any[])
        .map((o) => o.variant_id)
        .filter((v): v is string => typeof v === "string" && v !== "")
    ),
  ]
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
