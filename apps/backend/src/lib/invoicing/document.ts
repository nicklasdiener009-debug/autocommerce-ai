import {
  allocateRefund,
  groupByRate,
  totalsOf,
  type InvoiceLine,
  type VatGroup,
} from "./calc"
import type { Seller } from "./seller"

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
  /** Date of supply (order date), YYYY-MM-DD. */
  supply_date: string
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
    title: string
    variant_title: string | null
    quantity: number
    unit_gross_minor: number
    gross_minor: number
    rate_bp: number
  }[]
  shipping: { name: string; gross_minor: number; rate_bp: number }[]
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
      description: i.variant_title ? `${i.title} (${i.variant_title})` : i.title,
      quantity: i.quantity,
      unit_gross_minor: i.unit_gross_minor,
      gross_minor: i.gross_minor,
      rate_bp: i.rate_bp,
      kind: "item" as const,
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
    supply_date: day(f.created_at),
    lines,
    vat,
    ...t,
  }
}

/** Credit note for `refund_minor` (gross, positive) against an invoice. */
export function buildCreditNoteDocument(
  original: InvoiceDocument,
  ref: { number_text: string; issued_at: string },
  refund_minor: number,
  reason?: string
): InvoiceDocument {
  const groups = allocateRefund(original.vat, refund_minor)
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
