import type { OrderShipment } from "@/lib/medusa/types"

/**
 * Order tracking view helpers (B139-05). Pure: the order page renders a
 * timeline from the shipment status the backend sends; nothing is fetched
 * from the carrier.
 */

export const TIMELINE_STEPS = [
  "paid",
  "preparing",
  "in_transit",
  "delivered",
] as const
export type TimelineStep = (typeof TIMELINE_STEPS)[number]

/** Statuses that mean the parcel will not arrive as planned. */
const PROBLEM_STATUSES = new Set(["exception", "lost", "returned_to_sender"])

export interface ShipmentProgress {
  /** Index into TIMELINE_STEPS of the step the parcel has reached. */
  reached: number
  delivered: boolean
  problem: boolean
}

/** A parcel counts as delivered when the carrier says so or a delivery date is set. */
export function isDelivered(s: Pick<OrderShipment, "status" | "delivered_at">) {
  return s.status === "delivered" || Boolean(s.delivered_at)
}

export function shipmentProgress(
  s: Pick<OrderShipment, "status" | "delivered_at">
): ShipmentProgress {
  if (isDelivered(s)) {
    return { reached: 3, delivered: true, problem: false }
  }
  if (PROBLEM_STATUSES.has(s.status)) {
    // The parcel left us; where it is now is unclear.
    return { reached: 2, delivered: false, problem: true }
  }
  if (s.status === "in_transit" || s.status === "out_for_delivery") {
    return { reached: 2, delivered: false, problem: false }
  }
  // pending and unknown statuses: label made, parcel not yet with the carrier.
  return { reached: 1, delivered: false, problem: false }
}

/** Query keys that may carry personal data (postcode, name, e-mail, phone, address). */
const PII_PARAM =
  /(zip|post|plz|email|e-mail|mail|name|phone|tel|address|street|house|city|naam|woonplaats|straat|huisnr|adres|stra(?:ß|ss)e|anschrift|(?:huis|haus|ruf|handy|mobil|mobiel)nummer|wohnort|lieferort)/iu
// The German "Ort" is a field name, not the end of "transport".
const CITY_FIELD = /(?:^|[^a-z0-9])ort(?:$|[^a-z0-9])/i

/**
 * Tracking link safe to put on the page: https only, no credentials, no
 * fragment, and no query parameter that may carry personal data (some carrier
 * links append the postcode). Returns null when nothing safe remains.
 */
export function safeTrackingUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== "https:" || u.username || u.password) return null
  for (const key of [...u.searchParams.keys()]) {
    // URLSearchParams has already decoded escaped names, including Straße.
    if (PII_PARAM.test(key) || CITY_FIELD.test(key)) u.searchParams.delete(key)
  }
  u.hash = ""
  return u.toString()
}
