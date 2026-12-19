/**
 * How the seller accounts for VAT on cross-border B2C sales (B162-05 tax
 * self-review, self-reviewed against official sources, not by an accountant).
 *
 * The invoice always charges destination-country VAT (Medusa tax lines follow
 * the shipping region, B119-04). That is only right when the seller declares
 * that VAT through the EU OSS Union scheme (or is VAT-registered in the
 * destination country). Below the EUR 10,000 EU-wide threshold, without that
 * choice, the seller's own country's VAT would apply instead. Which one holds
 * is the owner's decision (DEC id=legal-tax); until it is recorded in
 * LEGAL_SELLER_VAT_SCHEME every cross-border row is flagged, never assumed.
 *
 *   LEGAL_SELLER_VAT_SCHEME=oss_union   registered for the OSS Union scheme
 *   LEGAL_SELLER_VAT_SCHEME=none        no OSS registration (domestic only)
 *   unset or anything else              undecided
 */
export type VatScheme = "oss_union" | "none"

/** EU-27 ISO codes (Greece is EL in VAT contexts, GR as ISO 3166). */
export const EU_COUNTRIES: ReadonlySet<string> = new Set([
  "AT",
  "BE",
  "BG",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "ES",
  "FI",
  "FR",
  "GR",
  "EL",
  "HR",
  "HU",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SE",
  "SI",
  "SK",
])

export function vatSchemeFromEnv(
  env: NodeJS.ProcessEnv = process.env
): VatScheme | null {
  const v = (env.LEGAL_SELLER_VAT_SCHEME ?? "").trim().toLowerCase()
  return v === "oss_union" || v === "none" ? v : null
}

/**
 * OSS column of the accountant export for one buyer country:
 * - "no": domestic sale (buyer country = seller country)
 * - "yes": intra-EU B2C distance sale declared through OSS; the member state
 *   of consumption is the buyer country
 * - "not_registered": cross-border sale charged at destination VAT while the
 *   seller says it has no OSS registration: VAT is owed in the destination
 *   country, so this needs a local registration or a correction
 * - "review": scheme undecided, seller country missing or not EU, or buyer
 *   outside the EU
 */
export type OssFlag = "no" | "yes" | "not_registered" | "review"

export function ossFlag(
  buyerCountry: string,
  sellerCountry: string,
  scheme: VatScheme | null
): OssFlag {
  const b = buyerCountry.trim().toUpperCase()
  const s = sellerCountry.trim().toUpperCase()
  if (!EU_COUNTRIES.has(s) || !EU_COUNTRIES.has(b)) return "review"
  if (b === s) return "no"
  if (scheme === "oss_union") return "yes"
  if (scheme === "none") return "not_registered"
  return "review"
}
