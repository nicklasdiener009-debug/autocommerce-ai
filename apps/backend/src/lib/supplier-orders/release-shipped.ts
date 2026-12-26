import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { consumeReservations } from "../supplier/sync/medusa"

/** A Medusa reservation as the inventory module lists it. */
export type ReservationRow = {
  id: string
  line_item_id: string | null
  inventory_item_id: string
  location_id: string
  quantity: number
}

/** What a reservation is consumed down to (`to` 0 = deleted). */
export type Consumption = {
  reservation_id: string
  line_item_id: string
  inventory_item_id: string
  location_id: string
  from: number
  to: number
}

/** An order line: its current quantity and inventory item → required quantity. */
export type LineFacts = {
  quantity: number
  required: Map<string, number>
}

type Trace = {
  supplier_orders: {
    items: { id: string; order_line_id: string }[]
    shipments: {
      items: { supplier_order_item_id: string; quantity: number }[]
    }[]
  }[]
}

/**
 * Units of each customer order line that left a supplier in a recorded
 * parcel, over every supplier order of the order (any parcel status: lost or
 * returned goods still left the supplier's stock; a parcel on a cancelled
 * supplier order counts too, the goods left anyway).
 */
export function shippedUnitsByLine(trace: Trace): Map<string, number> {
  const out = new Map<string, number>()
  for (const so of trace.supplier_orders ?? []) {
    const lineOf = new Map(so.items.map((i) => [i.id, i.order_line_id]))
    for (const s of so.shipments ?? [])
      for (const it of s.items ?? []) {
        const line = lineOf.get(it.supplier_order_item_id)
        const q = Number(it.quantity)
        if (!line || !Number.isSafeInteger(q) || q < 1) continue
        out.set(line, (out.get(line) ?? 0) + q)
      }
  }
  return out
}

/**
 * B157-03 (G2): plans how far each reservation of a shipped line is consumed.
 * State based, so it is idempotent: the reservation of (line, inventory item)
 * may hold at most (line quantity - shipped units) x required quantity; only
 * reservations above that are lowered. A replay or a second event for the
 * same parcel plans nothing. Per line only; an inventory item without a known
 * required quantity is left alone (never guessed).
 */
export function planShippedConsumption(
  reservations: readonly ReservationRow[],
  lines: ReadonlyMap<string, LineFacts>,
  shipped: ReadonlyMap<string, number>
): Consumption[] {
  const groups = new Map<string, ReservationRow[]>()
  for (const r of reservations) {
    if (!r.line_item_id || !shipped.get(r.line_item_id)) continue
    const k = `${r.line_item_id}\u0000${r.inventory_item_id}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const out: Consumption[] = []
  for (const rows of groups.values()) {
    const line = rows[0].line_item_id!
    const facts = lines.get(line)
    const rq = facts?.required.get(rows[0].inventory_item_id)
    if (!facts || !rq || !Number.isFinite(facts.quantity)) continue
    const remaining = Math.max(
      0,
      facts.quantity - Math.min(shipped.get(line) ?? 0, facts.quantity)
    )
    let budget = remaining * rq
    for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const from = Number(r.quantity)
      const to = Math.min(from, budget)
      budget -= to
      if (to < from)
        out.push({
          reservation_id: r.id,
          line_item_id: line,
          inventory_item_id: r.inventory_item_id,
          location_id: r.location_id,
          from,
          to,
        })
    }
  }
  return out
}

type SupplierOrders = {
  getTrace: (order_id: string, store_id: string) => Promise<Trace>
}

/**
 * B157-03 (G2, lead decision): a supplier parcel never creates a Medusa
 * fulfilment, so Medusa never consumes the reservation and, for
 * supplier-owned variants (stocked = max(target, reserved)), sellable stock
 * shrank with every order. When a parcel is recorded, the reservations of
 * its lines are consumed by the shipped units, per line, mirroring the D1
 * release (B156-01): under the inventory items' lock the level is written
 * first (supplier-owned: lowered to max(target, remaining reserved); others:
 * stocked - consumed, as a Medusa fulfilment does), then the reservations
 * are lowered or deleted. Idempotent (state based); a cancel that already
 * deleted the reservations leaves nothing to consume. Refund holds
 * (shipment_after_cancel) are not touched. Returns what was consumed.
 */
export async function releaseShippedReservations(
  container: MedusaContainer,
  store_id: string,
  order_id: string
): Promise<Consumption[]> {
  const so = container.resolve(SUPPLIER_ORDER_MODULE) as SupplierOrders
  let trace: Trace
  try {
    trace = await so.getTrace(order_id, store_id)
  } catch (e) {
    if ((e as any)?.status === 404 || (e as any)?.code === "not_found")
      return []
    throw e
  }
  const shipped = shippedUnitsByLine(trace)
  if (!shipped.size) return []
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
  const { data } = await query.graph({
    entity: "order",
    fields: ["items.id", "items.quantity", "items.variant_id"],
    filters: { id: order_id },
  })
  const items = ((data?.[0]?.items ?? []) as any[]).filter(
    (i) => typeof i?.id === "string" && shipped.has(i.id)
  )
  const variantIds = [
    ...new Set(
      items
        .map((i) => i.variant_id)
        .filter((v): v is string => typeof v === "string")
    ),
  ]
  if (!variantIds.length) return []
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "inventory_items.inventory_item_id",
      "inventory_items.required_quantity",
    ],
    filters: { id: variantIds },
  })
  const requiredOf = new Map<string, Map<string, number>>(
    (variants as any[]).map((v) => [
      v.id,
      new Map(
        ((v.inventory_items ?? []) as any[]).map((l) => [
          l.inventory_item_id as string,
          Number(l.required_quantity ?? 1),
        ])
      ),
    ])
  )
  const lines = new Map<string, LineFacts>(
    items.map((i) => [
      i.id as string,
      {
        quantity: Number(i.quantity),
        required: requiredOf.get(i.variant_id) ?? new Map(),
      },
    ])
  )
  return consumeReservations(container, {
    line_item_ids: [...lines.keys()],
    variantIds,
    plan: (rows) => planShippedConsumption(rows, lines, shipped),
  })
}
