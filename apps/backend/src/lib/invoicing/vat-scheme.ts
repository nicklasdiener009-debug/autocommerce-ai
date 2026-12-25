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
 * - "local_registration" (B178-02, from ossFlagForDispatch only): the supply
 *   to the buyer is domestic in the buyer's member state (goods dispatched
 *   from there, or a dropship chain whose transport the supplier carries):
 *   VAT registration there, OSS does not cover it
 * - "import_review" (B178-02, from ossFlagForDispatch only): goods dispatched
 *   from outside the EU: an import (import VAT or IOSS), not an OSS Union sale
 */
export type OssFlag =
  | "no"
  | "yes"
  | "not_registered"
  | "review"
  | "local_registration"
  | "import_review"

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

/**
 * Who carries the transport in a dropship chain (supplier -> seller -> buyer,
 * the supplier ships). B178-02, self-reviewed against official sources, not
 * by an accountant (rule and sources: docs/operations/vat-oss.md).
 *
 * In a chain only one supply can be the moving (intra-Community) one (CJEU
 * C-245/04 EMAG; art. 36a Directive 2006/112/EC for an intermediary who
 * transports; UNVERIFIED against the article text in this container):
 *   DROPSHIP_TRANSPORT_BY=seller    the seller contracts the transport (goods
 *                                   dispatched "by or on behalf of" the
 *                                   seller, art. 14(4)): a distance sale by
 *                                   the seller, destination VAT via OSS
 *   DROPSHIP_TRANSPORT_BY=supplier  the supplier's own supply carries the
 *                                   transport (usual dropship): the seller's
 *                                   sale is domestic in the buyer's member
 *                                   state, VAT registration there
 *   unset or anything else          undecided: every such row is "review"
 * One value for all suppliers: when suppliers differ, leave it unset.
 */
export type DropshipTransport = "seller" | "supplier"

export function dropshipTransportFromEnv(
  env: NodeJS.ProcessEnv = process.env
): DropshipTransport | null {
  const v = (env.DROPSHIP_TRANSPORT_BY ?? "").trim().toLowerCase()
  return v === "seller" || v === "supplier" ? v : null
}

/** ISO 3166 GR and the VAT prefix EL are the same member state. */
const cc = (c: string | null | undefined) => {
  const v = (c ?? "").trim().toUpperCase()
  return v === "EL" ? "GR" : v
}

/**
 * OSS column for one document when its goods may be dispatched from a country
 * other than the seller's (B178-02). `dispatch` = dispatch country per item
 * line (null or "" = unknown); undefined or empty = own stock, dispatched
 * from the seller's country, same as ossFlag. A listed country is always a
 * supplier's, even the seller's own (IR-W2-241 M1). Fail closed: an unknown
 * dispatch country, an undecided transport or lines that disagree give
 * "review", never "yes" or "no".
 */
export function ossFlagForDispatch(
  buyerCountry: string,
  sellerCountry: string,
  scheme: VatScheme | null,
  dispatch: readonly (string | null)[] | undefined,
  transport: DropshipTransport | null
): OssFlag {
  const b = cc(buyerCountry)
  const s = cc(sellerCountry)
  const base = ossFlag(b, s, scheme)
  if (!EU_COUNTRIES.has(s) || !EU_COUNTRIES.has(b)) return "review"
  if (!dispatch || dispatch.length === 0) return base
  const flags = new Set<OssFlag>()
  for (const raw of dispatch) {
    const d = cc(raw)
    if (!d) flags.add("review")
    // IR-W2-241 M1: a supplier line from the seller's own state is own stock
    // only when the seller carries the transport (or the buyer is domestic).
    else if (d === s)
      flags.add(
        b === s || transport === "seller"
          ? base
          : transport === "supplier"
            ? "local_registration"
            : "review"
      )
    else if (!EU_COUNTRIES.has(d)) flags.add("import_review")
    // Dispatched and delivered in the same other member state: a domestic
    // supply there whoever carries the transport.
    else if (d === b) flags.add("local_registration")
    else if (transport === "seller")
      // Distance sale by the seller to Y; to the seller's own state it is
      // declared domestically, not through OSS.
      flags.add(base)
    else if (transport === "supplier")
      // Static supply in Y after the moving supply: domestic in Y. In the
      // seller's own state the seller also books an intra-Community
      // acquisition (accountant), not an OSS item.
      flags.add(b === s ? "no" : "local_registration")
    else flags.add("review")
  }
  return flags.size === 1 ? [...flags][0] : "review"
}
