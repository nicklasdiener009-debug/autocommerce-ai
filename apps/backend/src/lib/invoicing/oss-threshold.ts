import type { DropshipTransport, VatScheme } from "./vat-scheme"
import { EU_COUNTRIES } from "./vat-scheme"

/**
 * EU EUR 10,000 distance-sales threshold (B165-10; self-reviewed against
 * official sources, not by an accountant). VAT Directive art. 59c(1)(c) as
 * inserted by Directive (EU) 2017/2455: the seller may charge its own
 * country's VAT on intra-EU B2C distance sales only while their total value
 * excl. VAT does not exceed EUR 10,000 in the current CALENDAR year and did
 * not in the preceding one. Once exceeded, destination VAT applies from the
 * sale that crosses it. One EU-wide total, not per country.
 * Rule, sources and owner steps: docs/operations/vat-oss.md.
 *
 * Pure: documents in, totals and a level out. EUR minor units, bigint sums.
 */
export const OSS_THRESHOLD_MINOR = 1_000_000n // EUR 10,000.00
export const OSS_WARN_MINOR = 800_000n // 80 %

export type OssLevel = "ok" | "warn80" | "over"

/** Seller timezone for the calendar-year cut (B170-05, IR-201 L2). */
export const DEFAULT_OSS_TIMEZONE = "Europe/Amsterdam"

/** The fields of an invoicing row the threshold needs (InvoiceRow fits). */
export type ThresholdDocument = {
  series: "invoice" | "credit_note"
  currency: string
  issued_at: string
  document: { buyer: { country_code: string }; net_minor: number }
  /**
   * B170-05: dispatch country of each item line (ISO 3166-1 alpha-2, from the
   * fulfilling supplier; null = unknown). Absent = own stock, dispatched from
   * the seller's country. Art. 14(4), 33 and 59c(1)(b) Directive 2006/112/EC
   * count a distance sale in the member state the goods are dispatched FROM.
   */
  dispatch_countries?: (string | null)[]
}

export type OssThresholdResult = {
  year: number
  cross_border_net_minor: bigint
  prev_year_net_minor: bigint
  level: OssLevel
  /** Cross-border documents not in EUR: not converted, not counted. */
  non_eur_documents: number
  documents_counted: number
  /**
   * Member states goods were dispatched from, other than the seller's (or
   * the seller's own, by a supplier, unless DROPSHIP_TRANSPORT_BY=seller;
   * IR-W2-241 M1), on EU-buyer documents of the year or the one before; the
   * pseudo country "unknown" when a supplier's dispatch country is not known.
   */
  other_dispatch_countries: string[]
  /** Non-EU dispatch countries (imports: import VAT or IOSS), B178-02. */
  third_country_dispatch: string[]
  /** Level is "over" because of dispatch, not because of the totals (IR-204 L4). */
  forced_by_dispatch: boolean
  /**
   * Member states where the seller's sale is domestic: buyer = dispatch
   * country != seller, or (DROPSHIP_TRANSPORT_BY=supplier) the buyer's member
   * state of an intra-EU dropship. VAT registration there.
   */
  foreign_vat_countries: string[]
}

/** Calendar year of an instant in the seller's timezone. */
export function yearIn(date: Date, timeZone: string): number {
  const y = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" })
    .formatToParts(date)
    .find((p) => p.type === "year")?.value
  return Number(y)
}

const norm = (c: string) => {
  const u = (c ?? "").trim().toUpperCase()
  return u === "EL" ? "GR" : u
}

/** Signed net of one document: invoices add, credit notes subtract. */
function signedNet(d: ThresholdDocument): bigint {
  const net = BigInt(Math.trunc(Math.abs(Number(d.document.net_minor) || 0)))
  return d.series === "credit_note" ? -net : net
}

/** A sale counts when the buyer is in the EU and not in the seller's country. */
export function isIntraEuDistanceSale(
  buyerCountry: string,
  sellerCountry: string
): boolean {
  const b = (buyerCountry ?? "").trim().toUpperCase()
  const s = (sellerCountry ?? "").trim().toUpperCase()
  return EU_COUNTRIES.has(b) && EU_COUNTRIES.has(s) && norm(b) !== norm(s)
}

export function levelFor(current: bigint, previous: bigint): OssLevel {
  if (current > OSS_THRESHOLD_MINOR || previous > OSS_THRESHOLD_MINOR)
    return "over"
  if (current >= OSS_WARN_MINOR) return "warn80"
  return "ok"
}

/**
 * Totals for the UTC calendar year of `now` and the year before, by issue
 * date. Throws when the seller country is not an EU country: without it no
 * sale can be classed as domestic or cross-border.
 */
export function ossThreshold(
  docs: readonly ThresholdDocument[],
  sellerCountry: string,
  now: Date,
  timeZone: string = DEFAULT_OSS_TIMEZONE,
  /** B178-02: DROPSHIP_TRANSPORT_BY (vat-scheme.ts); null = undecided. */
  transport: DropshipTransport | null = null
): OssThresholdResult {
  const s = norm(sellerCountry)
  if (!EU_COUNTRIES.has(s)) throw new Error("seller_country_not_eu")
  const year = yearIn(now, timeZone)
  let current = 0n
  let previous = 0n
  let nonEur = 0
  let counted = 0
  const other = new Set<string>()
  const foreign = new Set<string>()
  const third = new Set<string>()
  for (const d of docs) {
    const y = yearIn(new Date(d.issued_at), timeZone)
    if (y !== year && y !== year - 1) continue
    const buyer = norm(d.document?.buyer?.country_code ?? "")
    // Buyer outside the EU: an export, not a distance sale.
    if (!EU_COUNTRIES.has(buyer)) continue
    // Dispatch countries of the item lines; no list = own stock in the seller's country.
    const dispatched = (d.dispatch_countries ?? [s]).map((c) =>
      c === null || c === undefined || !String(c).trim() ? "unknown" : norm(c)
    )
    // IR-W2-241 M1: a listed country is a supplier's. A supplier in the
    // seller's own state is home-route stock only when the seller carries the
    // transport (or the buyer is domestic); else it is reported like any
    // other dispatch (country = seller's) and not counted.
    const supplierLines = (d.dispatch_countries ?? []).length > 0
    const away = dispatched.filter(
      (c) => c !== s || (supplierLines && buyer !== s && transport !== "seller")
    )
    if (away.length > 0) {
      // Any line dispatched elsewhere breaks the home-VAT route for the whole
      // document: it is not counted, and the countries are reported.
      for (const c of away) {
        // B178-02 (IR-204 L1): goods from outside the EU are imports, not
        // intra-EU distance sales: reported apart.
        if (c !== "unknown" && !EU_COUNTRIES.has(c)) {
          third.add(c)
          continue
        }
        other.add(c)
        if (c === buyer) foreign.add(c)
        // B178-02: when the supplier carries the transport, the seller's sale
        // is domestic in the buyer's member state: registration there.
        else if (c !== "unknown" && transport === "supplier" && buyer !== s)
          foreign.add(buyer)
      }
      continue
    }
    if (buyer === s) continue
    if ((d.currency ?? "").trim().toUpperCase() !== "EUR") {
      nonEur++
      continue
    }
    counted++
    if (y === year) current += signedNet(d)
    else previous += signedNet(d)
  }
  return {
    year,
    cross_border_net_minor: current,
    prev_year_net_minor: previous,
    // IR-201 L1: documents not in EUR are not converted, so the total is
    // unknown: at least warn80 while there are any.
    level: maxLevel(
      levelFor(current, previous),
      nonEur > 0 ? "warn80" : "ok",
      other.size > 0 || third.size > 0 ? "over" : "ok"
    ),
    forced_by_dispatch:
      (other.size > 0 || third.size > 0) &&
      levelFor(current, previous) !== "over",
    non_eur_documents: nonEur,
    documents_counted: counted,
    other_dispatch_countries: [...other].sort(),
    foreign_vat_countries: [...foreign].sort(),
    third_country_dispatch: [...third].sort(),
  }
}

const RANK: Record<OssLevel, number> = { ok: 0, warn80: 1, over: 2 }
function maxLevel(...l: OssLevel[]): OssLevel {
  return l.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok" as OssLevel)
}

/** Separate high exception per year and dispatch country (B170-05). */
export const ossDispatchDedupeKey = (year: number, country: string) =>
  `oss_dispatch_other_ms:${year}:${country}`
/** Domestic supply in another member state: VAT registration there. */
export const foreignVatDedupeKey = (year: number, country: string) =>
  `foreign_vat_registration_needed:${year}:${country}`

/** One alert per level per calendar year. */
export const ossAlertDedupeKey = (year: number, level: OssLevel) =>
  `oss_threshold:${year}:${level}`

/** With OSS Union registration destination VAT already applies: info only. */
export const ossAlertInformational = (scheme: VatScheme | null) =>
  scheme === "oss_union"
