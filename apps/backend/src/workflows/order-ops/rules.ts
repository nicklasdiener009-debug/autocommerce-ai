import type { OrderOpsStatus } from "../../lib/order-ops/states"
import type { NoticeInput } from "../../modules/order-ops/service"

/**
 * Pure rules of the order operations orchestration (AG-009-04): fulfilment
 * progress from the supplier-order trace, the order_ops path that progress
 * allows, which customer notices it implies, and bounded backoff. No I/O.
 */

export type TraceShipment = {
  id: string
  status: string
  estimated_delivery: Date | string | null
  carrier_code?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  items: { supplier_order_item_id: string; quantity: number }[]
}

export type TraceSupplierOrder = {
  id: string
  status: string
  items: { id: string; quantity: number }[]
  shipments: TraceShipment[]
}

/** Supplier orders that no longer count for fulfilment. */
export const DEAD = new Set(["rejected", "cancelled"])
const PARCEL_DONE = new Set(["delivered", "lost", "returned_to_sender"])
const PARCEL_TROUBLE = new Set(["exception", "lost", "returned_to_sender"])

export type FulfilmentProgress = {
  ordered: number
  shipped: number
  delivered: number
  any_shipped: boolean
  all_shipped: boolean
  all_delivered: boolean
}

/**
 * Units ordered, shipped (any parcel recorded) and delivered (parcel status
 * delivered), over the live supplier orders. A shipped quantity never counts
 * above what the item ordered.
 */
export function fulfilmentProgress(
  supplierOrders: readonly TraceSupplierOrder[]
): FulfilmentProgress {
  let ordered = 0
  let shipped = 0
  let delivered = 0
  for (const so of supplierOrders) {
    if (DEAD.has(so.status)) continue
    const s = new Map<string, number>()
    const d = new Map<string, number>()
    for (const p of so.shipments)
      for (const i of p.items) {
        s.set(
          i.supplier_order_item_id,
          (s.get(i.supplier_order_item_id) ?? 0) + i.quantity
        )
        if (p.status === "delivered")
          d.set(
            i.supplier_order_item_id,
            (d.get(i.supplier_order_item_id) ?? 0) + i.quantity
          )
      }
    for (const item of so.items) {
      ordered += item.quantity
      shipped += Math.min(item.quantity, s.get(item.id) ?? 0)
      delivered += Math.min(item.quantity, d.get(item.id) ?? 0)
    }
  }
  return {
    ordered,
    shipped,
    delivered,
    any_shipped: shipped > 0,
    all_shipped: ordered > 0 && shipped >= ordered,
    all_delivered: ordered > 0 && delivered >= ordered,
  }
}

/**
 * The order_ops path fulfilment progress allows from a fulfilment status.
 * The frozen table has no in_fulfilment → fulfilled edge, so a complete
 * shipment records in_fulfilment → partially_fulfilled → fulfilled in one
 * transaction (lead decision, 2026-12-11). Null = nothing to change.
 */
export function fulfilmentPath(
  status: OrderOpsStatus,
  p: FulfilmentProgress
): OrderOpsStatus[] | null {
  const tail: OrderOpsStatus[] = p.all_delivered
    ? ["fulfilled", "completed"]
    : p.all_shipped
      ? ["fulfilled"]
      : []
  if (status === "in_fulfilment") {
    if (!p.any_shipped) return null
    return ["partially_fulfilled", ...tail]
  }
  if (status === "partially_fulfilled") return tail.length ? tail : null
  if (status === "fulfilled") return p.all_delivered ? ["completed"] : null
  return null
}

const time = (v: Date | string | null): number | null => {
  if (v === null || v === undefined) return null
  const t = new Date(v).getTime()
  return Number.isNaN(t) ? null : t
}

/** True when the parcel reports trouble or its reported estimate passed without delivery. */
export function parcelDelayed(p: TraceShipment, now: Date): boolean {
  if (PARCEL_TROUBLE.has(p.status)) return true
  if (PARCEL_DONE.has(p.status)) return false
  const eta = time(p.estimated_delivery)
  return eta !== null && eta < now.getTime()
}

/**
 * Notices the current state implies (dedupe keys make repeats harmless):
 * - partially_shipped per parcel that left units open, only while the order
 *   is not completely shipped (no "partial" next to "shipped");
 * - shipped once everything shipped, unless everything is already delivered;
 * - delivered once everything is delivered;
 * - delayed per parcel with trouble or an estimate in the past.
 */
export function deriveNotices(
  order_id: string,
  store_id: string,
  supplierOrders: readonly TraceSupplierOrder[],
  now: Date
): NoticeInput[] {
  const p = fulfilmentProgress(supplierOrders)
  const out: NoticeInput[] = []
  const add = (kind: NoticeInput["kind"], subject_ref: string) =>
    out.push({ order_id, store_id, kind, subject_ref })
  const live = supplierOrders.filter((so) => !DEAD.has(so.status))
  if (!p.all_shipped)
    for (const so of live)
      for (const s of so.shipments) add("partially_shipped", s.id)
  if (p.all_shipped && !p.all_delivered) add("shipped", order_id)
  if (p.all_delivered) add("delivered", order_id)
  for (const so of live)
    for (const s of so.shipments)
      if (parcelDelayed(s, now)) add("delayed", s.id)
  return out
}

/**
 * A notice that later events made untrue is not sent (review L1): a parcel
 * "partially shipped" once the whole order shipped or was delivered, and a
 * "delayed" parcel once the order was delivered.
 */
export function noticeSuperseded(
  kind: NoticeInput["kind"],
  siblingKinds: readonly string[]
): boolean {
  const has = (k: string) => siblingKinds.includes(k)
  if (kind === "partially_shipped") return has("shipped") || has("delivered")
  if (kind === "delayed") return has("delivered")
  return false
}

/** base * 2^attempts, capped. `attempts` counts earlier attempts (0 for the first wait). */
export function backoffMs(
  attempts: number,
  baseMs: number,
  capMs: number
): number {
  const n = Math.min(Math.max(Math.trunc(attempts), 0), 30)
  return Math.min(baseMs * 2 ** n, capMs)
}

/** A safe reason code for storage (lower-case, bounded), from untrusted text. */
export function reasonCode(v: unknown, fallback: string): string {
  const s = String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_:.-]+/g, "_")
    .slice(0, 96)
  return /^[a-z0-9_:.-]{1,96}$/.test(s) ? s : fallback
}
