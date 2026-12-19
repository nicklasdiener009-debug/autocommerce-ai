import type { VatScheme } from "./vat-scheme"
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

/** The fields of an invoicing row the threshold needs (InvoiceRow fits). */
export type ThresholdDocument = {
  series: "invoice" | "credit_note"
  currency: string
  issued_at: string
  document: { buyer: { country_code: string }; net_minor: number }
}

export type OssThresholdResult = {
  year: number
  cross_border_net_minor: bigint
  prev_year_net_minor: bigint
  level: OssLevel
  /** Cross-border documents not in EUR: not converted, not counted. */
  non_eur_documents: number
  documents_counted: number
}

const utcYear = (iso: string) => new Date(iso).getUTCFullYear()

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
  const norm = (c: string) => (c === "EL" ? "GR" : c)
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
  now: Date
): OssThresholdResult {
  const s = (sellerCountry ?? "").trim().toUpperCase()
  if (!EU_COUNTRIES.has(s)) throw new Error("seller_country_not_eu")
  const year = now.getUTCFullYear()
  let current = 0n
  let previous = 0n
  let nonEur = 0
  let counted = 0
  for (const d of docs) {
    const y = utcYear(d.issued_at)
    if (y !== year && y !== year - 1) continue
    if (!isIntraEuDistanceSale(d.document?.buyer?.country_code ?? "", s))
      continue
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
    level: levelFor(current, previous),
    non_eur_documents: nonEur,
    documents_counted: counted,
  }
}

/** One alert per level per calendar year. */
export const ossAlertDedupeKey = (year: number, level: OssLevel) =>
  `oss_threshold:${year}:${level}`

/** With OSS Union registration destination VAT already applies: info only. */
export const ossAlertInformational = (scheme: VatScheme | null) =>
  scheme === "oss_union"
