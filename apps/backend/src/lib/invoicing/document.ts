import {
  allocateRefund,
  groupByRate,
  splitGross,
  totalsOf,
  type InvoiceLine,
  type VatGroup,
} from "./calc"
import type { Seller } from "./seller"
import type { SupplyDate, SupplyDateKind } from "./supply-date"

/** Everything a stored invoice shows, frozen at issue time (the snapshot). */
export type InvoiceLocale = "nl-NL" | "de-DE"

export type Party = {
  name: string
  address_lines: string[]
  country_code: string
}

export type InvoiceDocument = {
  kind: "invoice" | "credit_note"
  locale: InvoiceLocale
  /** Upper-case ISO currency, e.g. EUR. */
  currency: string
  seller: Seller
  buyer: Party
  order_display_id: string
  /** Date of supply or of payment (see supply_date_kind), YYYY-MM-DD. */
  supply_date: string
  /**
   * B165-03: "delivery" = the order had shipped when issued, "payment" = paid
   * before shipping (VAT Directive art. 65, 226(7)). Absent on invoices issued
   * before B165-03 (order date under the old label); never rewritten.
   */
  supply_date_kind?: SupplyDateKind
  lines: InvoiceLine[]
  vat: VatGroup[]
  net_minor: number
  vat_minor: number
  gross_minor: number
  /** Credit notes only: the invoice this one corrects. */
  original?: { number_text: string; issued_on: string }
  reason?: string
}

export type OrderFacts = {
  display_id: string | number
  created_at: string
  currency_code: string
  locale: InvoiceLocale
  buyer: Party
  /** Order total (gross) in minor units, to cross-check the lines. */
  total_minor: number
  items: {
    order_line_id?: string
    title: string
    variant_title: string | null
    quantity: number
    unit_gross_minor: number
    gross_minor: number
    rate_bp: number
  }[]
  shipping: { name: string; gross_minor: number; rate_bp: number }[]
  /** B165-03: ship or payment date; absent = order date (legacy). */
  supply?: SupplyDate
}

export class InvoiceError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string
  ) {
    super(message)
  }
}

const day = (iso: string) => new Date(iso).toISOString().slice(0, 10)

export function buildInvoiceDocument(
  f: OrderFacts,
  seller: Seller
): InvoiceDocument {
  const lines: InvoiceLine[] = [
    ...f.items.map((i) => ({
      description: i.variant_title
        ? `${i.title} (${i.variant_title})`
        : i.title,
      quantity: i.quantity,
      unit_gross_minor: i.unit_gross_minor,
      gross_minor: i.gross_minor,
      rate_bp: i.rate_bp,
      kind: "item" as const,
      order_line_id: i.order_line_id,
    })),
    ...f.shipping
      .filter((s) => s.gross_minor !== 0)
      .map((s) => ({
        description: s.name,
        quantity: 1,
        unit_gross_minor: s.gross_minor,
        gross_minor: s.gross_minor,
        rate_bp: s.rate_bp,
        kind: "shipping" as const,
      })),
  ]
  const vat = groupByRate(lines)
  const t = totalsOf(vat)
  if (t.gross_minor !== f.total_minor) {
    throw new InvoiceError(
      "totals_mismatch",
      409,
      "invoice lines do not add up to the order total"
    )
  }
  return {
    kind: "invoice",
    locale: f.locale,
    currency: f.currency_code.toUpperCase(),
    seller,
    buyer: f.buyer,
    order_display_id: String(f.display_id),
    supply_date: f.supply?.date ?? day(f.created_at),
    ...(f.supply ? { supply_date_kind: f.supply.kind } : {}),
    lines,
    vat,
    ...t,
  }
}

/** Per rate: the invoice's gross minus what earlier credit notes already took. */
export function remainingGroups(
  original: InvoiceDocument,
  priorCredits: InvoiceDocument[]
): VatGroup[] {
  return original.vat.map((g) => {
    const prior = priorCredits
      .flatMap((c) => c.vat)
      .filter((x) => x.rate_bp === g.rate_bp)
    // Credit values are negative: remaining = original - credited.
    const gross = g.gross_minor + prior.reduce((s, x) => s + x.gross_minor, 0)
    const vat = g.vat_minor + prior.reduce((s, x) => s + x.vat_minor, 0)
    return {
      rate_bp: g.rate_bp,
      gross_minor: gross,
      net_minor: gross - vat,
      vat_minor: vat,
    }
  })
}

/** Gross value per rate of returned order lines (quantity share of the line). */
export function returnedByRate(
  original: InvoiceDocument,
  lines: { order_line_id: string; quantity: number }[]
): { rate_bp: number; gross_minor: number }[] {
  const out: { rate_bp: number; gross_minor: number }[] = []
  for (const r of lines) {
    const l = original.lines.find(
      (x) => x.kind === "item" && x.order_line_id === r.order_line_id
    )
    if (!l || l.quantity <= 0) continue
    const q = Math.min(r.quantity, l.quantity)
    out.push({
      rate_bp: l.rate_bp,
      gross_minor: Math.round((l.gross_minor * q) / l.quantity),
    })
  }
  return out
}

/**
 * Credit note for `refund_minor` (gross, positive) against an invoice,
 * allocated over the remaining per-rate amounts; `returned` (rates of the
 * returned lines) are credited first.
 */
export function buildCreditNoteDocument(
  original: InvoiceDocument,
  ref: { number_text: string; issued_at: string },
  refund_minor: number,
  remaining: VatGroup[] = original.vat,
  returned: { rate_bp: number; gross_minor: number }[] = [],
  reason?: string
): InvoiceDocument {
  let groups: VatGroup[]
  try {
    groups = allocateRefund(remaining, refund_minor, returned)
  } catch {
    throw new InvoiceError(
      "credit_exceeds_invoice",
      409,
      "credit notes would exceed the invoice total"
    )
  }
  groups = groups.filter((g) => g.gross_minor !== 0)
  // The description stays empty: the renderer words credit lines per locale.
  const lines: InvoiceLine[] = groups.map((g) => ({
    description: "",
    quantity: 1,
    unit_gross_minor: -g.gross_minor,
    gross_minor: -g.gross_minor,
    rate_bp: g.rate_bp,
    kind: "credit" as const,
  }))
  const vat = groups.map((g) => ({
    rate_bp: g.rate_bp,
    gross_minor: -g.gross_minor,
    net_minor: -g.net_minor,
    vat_minor: -g.vat_minor,
  }))
  const t = totalsOf(vat)
  return {
    ...original,
    kind: "credit_note",
    lines,
    vat,
    ...t,
    original: { number_text: ref.number_text, issued_on: day(ref.issued_at) },
    reason,
  }
}
