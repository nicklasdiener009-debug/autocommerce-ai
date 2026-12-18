import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { supplierCancelledUnits } from "../post-purchase/returns"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { reconcileReleasedStock } from "../supplier/sync/medusa"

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
