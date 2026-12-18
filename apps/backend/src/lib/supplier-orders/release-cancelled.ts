import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { supplierCancelledUnits } from "../post-purchase/returns"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import {
  reconcileReleasedStock,
  resolveStockLocationId,
  restoreReservedFloor,
} from "../supplier/sync/medusa"

type SupplierOrders = {
  listScoped: (
    f: { store_id: string; order_id: string },
    p: { limit: number }
  ) => Promise<{ supplier_orders: { id: string; status: string }[] }>
  getSupplierOrder: (
    id: string,
    store_id: string
  ) => Promise<{
    status: string
    items: { order_line_id: string; quantity: number }[]
  }>
}

/**
 * B156-01 (D1): a line the supplier cancelled never ships, so Medusa never
 * consumes its reservation; without this the units stayed reserved for ever
 * (not sellable, and for supplier-owned variants the sync keeps stocked >=
 * reserved, so the phantom reservation also pins the level). Releases the
 * reservations of the order's lines that EVERY supplier order holding them
 * cancelled (`supplierCancelledUnits`, the same rule the return cap uses).
 *
 * Order as the admin cancel (B135-08 M1): supplier-owned levels are lowered
 * first with these lines left out of the floor, then the reservations are
 * deleted under the inventory items' lock (the key Medusa's reservation steps
 * hold). Idempotent: a replay finds no reservation and deletes nothing, so a
 * reservation is released at most once. Returns the released line ids.
 */
export async function releaseSupplierCancelledReservations(
  container: MedusaContainer,
  store_id: string,
  order_id: string
): Promise<string[]> {
  const so = container.resolve(SUPPLIER_ORDER_MODULE) as SupplierOrders
  const { supplier_orders } = await so.listScoped(
    { store_id, order_id },
    { limit: 100 }
  )
  if (!supplier_orders.some((o) => o.status === "cancelled")) return []
  const full = await Promise.all(
    supplier_orders.map((o) => so.getSupplierOrder(o.id, store_id))
  )
  // Routing assigns whole lines to one supplier order (routing.ts), so a
  // line cancelled at every supplier holding it is cancelled in full and its
  // whole reservation goes (IR-W2-172 L1).
  const lines = supplierCancelledUnits(full).map((l) => l.order_line_id)
  if (!lines.length) return []
  const inventory = container.resolve(Modules.INVENTORY) as any
  const held = (await inventory.listReservationItems(
    { line_item_id: lines },
    { take: null }
  )) as { line_item_id: string; inventory_item_id: string }[]
  if (!held.length) return []
  const { data } = await (
    container.resolve(ContainerRegistrationKeys.QUERY) as any
  ).graph({
    entity: "order",
    fields: ["items.id", "items.variant_id"],
    filters: { id: order_id },
  })
  const variantIds = ((data?.[0]?.items ?? []) as any[])
    .filter((i) => lines.includes(i?.id) && typeof i?.variant_id === "string")
    .map((i) => i.variant_id as string)
  await reconcileReleasedStock(container, variantIds, { releasing: lines })
  const keys = [...new Set(held.map((r) => r.inventory_item_id))]
  const released = [...new Set(held.map((r) => r.line_item_id))]
  await (container.resolve(Modules.LOCKING) as any).execute(keys, async () => {
    await inventory.deleteReservationItemsByLineItem(released)
  })
  return released
}

/**
 * IR-W2-172 M1: a line released after a supplier cancel and then re-routed
 * (a new supplier-order generation, createFromRouting) is held for the order
 * again: every line of the new supplier order that has no reservation gets
 * one for its full quantity, at a location of the order's sales channel
 * holding the item (else any location holding it). Supplier-owned levels are
 * then raised to their reservations (floor, never above), as B135-08 does
 * after a refused cancel. A first generation finds the checkout's
 * reservations and changes nothing; a replay finds the new ones. Returns the
 * re-reserved line ids.
 */
export async function reReserveRoutedLines(
  container: MedusaContainer,
  store_id: string,
  supplier_order_id: string
): Promise<string[]> {
  const so = container.resolve(SUPPLIER_ORDER_MODULE) as {
    getSupplierOrder: (
      id: string,
      store_id: string
    ) => Promise<{
      order_id: string
      status: string
      items: { order_line_id: string; quantity: number }[]
    }>
  }
  const row = await so.getSupplierOrder(supplier_order_id, store_id)
  if (!row || row.status === "cancelled" || !row.items?.length) return []
  const lineIds = [...new Set(row.items.map((i) => i.order_line_id))]
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "sales_channel_id",
      "items.id",
      "items.quantity",
      "items.variant_id",
      "items.variant.manage_inventory",
      "items.variant.inventory_items.inventory_item_id",
      "items.variant.inventory_items.required_quantity",
    ],
    filters: { id: row.order_id },
  })
  const order = data?.[0]
  const items = ((order?.items ?? []) as any[]).filter(
    (i) => lineIds.includes(i?.id) && i?.variant?.manage_inventory
  )
  if (!items.length) return []
  let channelLocations: string[] = []
  if (typeof order.sales_channel_id === "string") {
    const sc = await query.graph({
      entity: "sales_channel",
      fields: ["stock_locations.id"],
      filters: { id: order.sales_channel_id },
    })
    channelLocations = ((sc.data?.[0]?.stock_locations ?? []) as any[]).map(
      (l) => l.id as string
    )
  }
  const inventory = container.resolve(Modules.INVENTORY) as any
  const wanted = items.flatMap((i) =>
    ((i.variant.inventory_items ?? []) as any[]).map((inv) => ({
      line_item_id: i.id as string,
      variant_id: i.variant_id as string,
      inventory_item_id: inv.inventory_item_id as string,
      quantity: Number(i.quantity) * Number(inv.required_quantity ?? 1),
    }))
  )
  if (!wanted.length) return []
  const keys = [...new Set(wanted.map((w) => w.inventory_item_id))]
  const levels = (await inventory.listInventoryLevels(
    { inventory_item_id: keys },
    { take: null }
  )) as { inventory_item_id: string; location_id: string }[]
  // IR-W2-175 M1: the line is bought from a supplier, so hold it at the
  // supplier's stock location when the item has a level there.
  const supplierLocation = await resolveStockLocationId(container).catch(
    () => null
  )
  const locationOf = (item: string) => {
    const at = levels.filter((l) => l.inventory_item_id === item)
    return (
      at.find((l) => l.location_id === supplierLocation) ??
      at.find((l) => channelLocations.includes(l.location_id)) ??
      at[0]
    )?.location_id
  }
  const done: string[] = []
  await (container.resolve(Modules.LOCKING) as any).execute(keys, async () => {
    const held = (await inventory.listReservationItems(
      { line_item_id: lineIds },
      { take: null }
    )) as { line_item_id: string }[]
    const create = wanted.filter(
      (w) =>
        !held.some((h) => h.line_item_id === w.line_item_id) &&
        locationOf(w.inventory_item_id)
    )
    if (!create.length) return
    await inventory.createReservationItems(
      create.map((w) => ({
        line_item_id: w.line_item_id,
        inventory_item_id: w.inventory_item_id,
        location_id: locationOf(w.inventory_item_id),
        quantity: w.quantity,
      }))
    )
    done.push(...new Set(create.map((w) => w.line_item_id)))
  })
  if (done.length) {
    const variantIds = wanted
      .filter((w) => done.includes(w.line_item_id))
      .map((w) => w.variant_id)
    await restoreReservedFloor(container, variantIds)
  }
  return done
}
