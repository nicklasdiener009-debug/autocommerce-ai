// Product safety information on the product page (B162-04b): Art. 19
// Regulation (EU) 2023/988 (GPSR) asks every online offer to show the
// manufacturer's name and postal + electronic address, the EU responsible
// person when the manufacturer is outside the EU, product identification
// (picture, type, identifier) and warnings or safety information in the
// shop's language. The catalogue import stores it as product
// metadata.ac_safety (apps/backend/src/lib/product-safety). Pure.
// Self-reviewed against official sources, not by a lawyer.

export interface SafetyParty {
  name: string
  address: string
  contact: string
  country: string
}

export interface SafetyView {
  manufacturer: SafetyParty
  responsiblePerson: SafetyParty | null
  /** Warnings in the page's locale, or null when the feed has none. */
  warnings: string | null
}

const EU = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
])

const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() && v.length <= max && !/[<>]/.test(v)
    ? v.trim()
    : null

function party(v: unknown): SafetyParty | null {
  if (!v || typeof v !== "object") return null
  const o = v as Record<string, unknown>
  const name = str(o.name, 200)
  const address = str(o.address, 500)
  const contact = str(o.contact, 300)
  const country =
    typeof o.country === "string" && /^[A-Z]{2}$/.test(o.country)
      ? o.country
      : null
  return name && address && contact && country
    ? { name, address, contact, country }
    : null
}

/** Complete safety information or null (an incomplete record counts as none). */
export function readSafety(
  metadata: unknown,
  locale: "nl" | "de"
): SafetyView | null {
  const raw = (metadata as { ac_safety?: unknown } | null | undefined)
    ?.ac_safety
  if (!raw || typeof raw !== "object") return null
  const s = raw as Record<string, unknown>
  const manufacturer = party(s.manufacturer)
  if (!manufacturer) return null
  const responsiblePerson = party(s.responsible_person)
  if (!EU.has(manufacturer.country)) {
    if (!responsiblePerson || !EU.has(responsiblePerson.country)) return null
  }
  const w = (s.warnings ?? {}) as Record<string, unknown>
  return {
    manufacturer,
    responsiblePerson,
    warnings: str(w[locale === "de" ? "de-DE" : "nl-NL"], 2000),
  }
}

/** Fail closed (B168-11): no safety information, no sale, unless STOREFRONT_GPSR_REQUIRED=0 (demo/test data). */
export function gpsrRequired(
  env: Record<string, string | undefined> = process.env
): boolean {
  // B170-04: never off in production, whatever the switch.
  if (env.NODE_ENV === "production") return true
  return env.STOREFRONT_GPSR_REQUIRED !== "0"
}

/** A contact that is an https URL is a link; anything else is shown as text. */
export function contactHref(contact: string): string | null {
  if (/^https:\/\/\S+$/.test(contact)) return contact
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact)) return `mailto:${contact}`
  return null
}
