/**
 * What the order status page may offer a customer (AG-016-05): shipments with
 * tracking, and whether a cancel or return request makes sense. Pure, so the
 * rules are unit tested; the backend still decides every request.
 */

/** order_ops states from which a cancellation can start (matches `requestCancel`). */
const CANCELLABLE = new Set([
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "risk_review",
  "awaiting_approval",
  "blocked_by_policy",
])

export type ShipmentRow = {
  carrier_code?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  status?: string | null
  estimated_delivery?: Date | string | null
  delivered_at?: Date | string | null
}

export type CustomerShipment = {
  carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
  status: string
  estimated_delivery: string | null
  delivered_at: string | null
}

export type CustomerActions = {
  can_cancel: boolean
  can_return: boolean
  cancellation_requested: boolean
}

import { allowedAnyCarrierUrl } from "../supplier-orders/carriers"

/** https only and no credentials; anything else is dropped. */
function safeHttps(v: unknown): string | null {
  if (typeof v !== "string") return null
  try {
    const u = new URL(v)
    return u.protocol === "https:" && !u.username && !u.password
      ? u.toString()
      : null
  } catch {
    return null
  }
}

const iso = (v: unknown): string | null => {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(String(v))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export function presentShipments(rows: ShipmentRow[]): CustomerShipment[] {
  return rows.map((s) => ({
    carrier: s.carrier_code ?? null,
    tracking_number: s.tracking_number ?? null,
    tracking_url: safeHttps(s.tracking_url),
    status: s.status ?? "pending",
    estimated_delivery: iso(s.estimated_delivery),
    delivered_at: iso(s.delivered_at),
  }))
}

/**
 * A Medusa-native fulfilment as the order graph returns it
 * (`fulfillments.id, shipped_at, delivered_at, canceled_at, labels.*`).
 */
export type NativeFulfilmentRow = {
  id?: string | null
  shipped_at?: Date | string | null
  delivered_at?: Date | string | null
  canceled_at?: Date | string | null
  labels?:
    { tracking_number?: string | null; tracking_url?: string | null }[] | null
}

const TRACKING_NUMBER = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/

/**
 * Native Medusa fulfilments (an admin creates one by hand, B150-05) as
 * customer shipments, after the supplier-order ones. Rules: a cancelled
 * fulfilment is not shown; one that is neither shipped nor has a tracking
 * number is not shown yet; the carrier is unknown (null); the tracking URL
 * must pass the carrier allow-list (not just https, B148-03b); the tracking
 * number must look like one; a number already shown from a supplier shipment
 * is not repeated. Status: delivered, in_transit (shipped) or pending.
 */
export function presentNativeFulfilments(
  rows: NativeFulfilmentRow[],
  shown: Pick<CustomerShipment, "tracking_number">[] = []
): CustomerShipment[] {
  const seen = new Set(
    shown.map((s) => s.tracking_number).filter((n): n is string => !!n)
  )
  const out: CustomerShipment[] = []
  for (const f of rows) {
    if (f.canceled_at) continue
    const label = (f.labels ?? []).find(
      (l) => l?.tracking_number || l?.tracking_url
    )
    const raw = label?.tracking_number
    const number =
      typeof raw === "string" && TRACKING_NUMBER.test(raw.trim())
        ? raw.trim()
        : null
    const shipped = iso(f.shipped_at)
    const delivered = iso(f.delivered_at)
    if (!shipped && !delivered && !number) continue
    if (number && seen.has(number)) continue
    if (number) seen.add(number)
    out.push({
      carrier: null,
      tracking_number: number,
      tracking_url: allowedAnyCarrierUrl(label?.tracking_url),
      status: delivered ? "delivered" : shipped ? "in_transit" : "pending",
      estimated_delivery: null,
      delivered_at: delivered,
    })
  }
  return out
}

/** `opsStatus` null = no order_ops record yet (a cancel request creates it). */
export function customerActions(
  opsStatus: string | null,
  shipments: Pick<CustomerShipment, "status">[]
): CustomerActions {
  const delivered = shipments.some((s) => s.status === "delivered")
  return {
    can_cancel:
      !delivered && (opsStatus === null || CANCELLABLE.has(opsStatus)),
    can_return:
      delivered || opsStatus === "fulfilled" || opsStatus === "completed",
    cancellation_requested: opsStatus === "cancellation_requested",
  }
}
