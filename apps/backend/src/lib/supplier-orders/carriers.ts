/**
 * Carrier allow-list for tracking URLs (commerce-operations.md 4.5). A URL is
 * stored only if it is https, carries no credentials, uses port 443 (or none)
 * and its host is exactly one of the hosts listed for its carrier. Anything
 * else is dropped and recorded as `tracking_url_rejected`. Exact host match:
 * no wildcard subdomains, so a look-alike host never passes.
 */
export const CARRIERS = {
  postnl: ["jouw.postnl.nl", "postnl.nl", "www.postnl.nl"],
  dhl: ["www.dhl.com", "www.dhl.de", "my.dhlecommerce.nl", "my.dhlparcel.nl"],
  dpd: ["tracking.dpd.de", "www.dpd.com"],
  gls: ["gls-group.com", "www.gls-info.nl"],
  ups: ["www.ups.com"],
  /** Simulation connector parcels: never have a URL. */
  simulation: [],
} as const satisfies Record<string, readonly string[]>

export type CarrierCode = keyof typeof CARRIERS

export const CARRIER_CODES = Object.keys(CARRIERS) as CarrierCode[]

export type TrackingUrlCheck =
  { ok: true; url: string } | { ok: false; reason: TrackingUrlRejection }

export type TrackingUrlRejection =
  | "unknown_carrier"
  | "malformed"
  | "not_https"
  | "credentials"
  | "port"
  | "host_not_allowed"
  | "too_long"

export function isCarrierCode(code: unknown): code is CarrierCode {
  return (
    typeof code === "string" &&
    Object.prototype.hasOwnProperty.call(CARRIERS, code)
  )
}

/** Checks one tracking URL for a carrier; returns the normalised URL or the reason. */
export function checkTrackingUrl(
  carrier_code: string | null | undefined,
  raw: string
): TrackingUrlCheck {
  if (!isCarrierCode(carrier_code))
    return { ok: false, reason: "unknown_carrier" }
  if (raw.length > 2048) return { ok: false, reason: "too_long" }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: "malformed" }
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not_https" }
  if (url.username !== "" || url.password !== "")
    return { ok: false, reason: "credentials" }
  // URL drops the default port, so "" means 443 here.
  if (url.port !== "" && url.port !== "443")
    return { ok: false, reason: "port" }
  const hosts: readonly string[] = CARRIERS[carrier_code]
  if (!hosts.includes(url.hostname.toLowerCase()))
    return { ok: false, reason: "host_not_allowed" }
  return { ok: true, url: url.toString() }
}

/**
 * A tracking URL whose carrier is not known (a Medusa fulfilment label has no
 * carrier code): accepted only when it passes the allow-list of at least one
 * carrier. Returns the normalised URL or null.
 */
export function allowedAnyCarrierUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  for (const code of CARRIER_CODES) {
    const r = checkTrackingUrl(code, raw)
    if (r.ok) return r.url
  }
  return null
}
