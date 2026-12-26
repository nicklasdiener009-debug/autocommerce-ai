import PDFDocument from "pdfkit"
import { exponentOf } from "./calc"
import type { InvoiceDocument, InvoiceLocale } from "./document"

/** What the PDF needs besides the frozen document: the stored identity. */
export type InvoiceHead = {
  number_text: string
  issued_at: string
}

type Copy = {
  invoice: string
  creditNote: string
  draft: string
  number: string
  date: string
  supplyDate: string
  /** B165-03 labels: goods shipped before issue / paid before shipping. */
  deliveryDate: string
  paymentDate: string
  paymentNote: string
  order: string
  seller: string
  buyer: string
  vatId: string
  registration: string
  description: string
  qty: string
  unit: string
  unitNet: string
  netNote: string
  rate: string
  amount: string
  net: string
  vat: string
  gross: string
  shipping: string
  refund: string
  corrects: string
  reason: string
  total: string
  inclVat: (currency: string) => string
  note: string
  pricesIncl: string
}

const DRAFT_NL = "CONCEPT - boekhoudkundige controle vereist"
const DRAFT_DE = "ENTWURF - Prüfung durch Steuerberater erforderlich"

export const COPY: Record<InvoiceLocale, Copy> = {
  "nl-NL": {
    invoice: "Factuur",
    creditNote: "Creditnota",
    draft: DRAFT_NL,
    number: "Factuurnummer",
    date: "Factuurdatum",
    supplyDate: "Leveringsdatum",
    deliveryDate: "Leveringsdatum (verzonden)",
    paymentDate: "Datum vooruitbetaling",
    paymentNote:
      "Betaald voor levering; de verzenddatum staat in de verzendbevestiging.",
    order: "Bestelnummer",
    seller: "Verkoper",
    buyer: "Klant",
    vatId: "btw-nummer",
    registration: "Handelsregister",
    description: "Omschrijving",
    qty: "Aantal",
    unit: "Prijs incl. btw",
    unitNet: "Prijs excl. btw",
    netNote:
      "Netto stukprijzen zijn informatief; de btw wordt per tarief berekend.",
    rate: "btw %",
    amount: "Bedrag incl. btw",
    net: "Netto",
    vat: "btw",
    gross: "Bruto",
    shipping: "Verzendkosten",
    refund: "Terugbetaling",
    corrects: "Betreft factuur",
    reason: "Reden",
    total: "Totaal",
    inclVat: (c) => `Alle bedragen in ${c}, prijzen inclusief btw.`,
    note: "Dit document is een concept en nog niet door een boekhouder gecontroleerd.",
    pricesIncl: "",
  },
  "de-DE": {
    invoice: "Rechnung",
    // Not "Gutschrift": in German VAT law that word means self-billing by the
    // buyer (§14 Abs. 2 S. 2 UStG); BMF 25.10.2013 calls a seller's correction
    // a "kaufmännische Gutschrift". The clearer heading is used (B162-05).
    creditNote: "Rechnungskorrektur",
    draft: DRAFT_DE,
    number: "Rechnungsnummer",
    date: "Rechnungsdatum",
    supplyDate: "Leistungsdatum",
    deliveryDate: "Lieferdatum (Versand)",
    paymentDate: "Datum der Vorauszahlung",
    paymentNote:
      "Vor der Lieferung bezahlt; das Versanddatum steht in der Versandbestätigung.",
    order: "Bestellnummer",
    seller: "Verkäufer",
    buyer: "Kunde",
    vatId: "USt-IdNr.",
    registration: "Handelsregister",
    description: "Beschreibung",
    qty: "Menge",
    unit: "Preis inkl. MwSt.",
    unitNet: "Preis exkl. MwSt.",
    netNote:
      "Netto-Einzelpreise sind informativ; die MwSt. wird je Steuersatz berechnet.",
    rate: "MwSt. %",
    amount: "Betrag inkl. MwSt.",
    net: "Netto",
    vat: "MwSt.",
    gross: "Brutto",
    shipping: "Versandkosten",
    refund: "Erstattung",
    corrects: "Zur Rechnung",
    reason: "Grund",
    total: "Gesamt",
    inclVat: (c) => `Alle Beträge in ${c}, Preise inklusive MwSt.`,
    note: "Dieses Dokument ist ein Entwurf und noch nicht von einem Steuerberater geprüft.",
    pricesIncl: "",
  },
}

export function money(minor: number, currency: string, l: InvoiceLocale) {
  return new Intl.NumberFormat(l, { style: "currency", currency }).format(
    minor / 10 ** exponentOf(currency)
  )
}

export function ratePct(bp: number, l: InvoiceLocale): string {
  return `${new Intl.NumberFormat(l, { maximumFractionDigits: 2 }).format(bp / 100)} %`
}

/**
 * Display only: gross unit price / (1 + rate), rounded half up to 4 decimals
 * of the major unit. Never used for VAT or totals (those stay per rate group).
 */
export function netUnitText(
  unitGrossMinor: number,
  rateBp: number,
  currency: string,
  l: InvoiceLocale
): string {
  const e = exponentOf(currency)
  const scale = 10 ** (4 - e) // 4-decimal units per minor unit
  const sign = unitGrossMinor < 0 ? -1 : 1
  const num = Math.abs(unitGrossMinor) * scale * 10000
  const den = 10000 + rateBp
  const v4 = sign * Math.floor((num * 2 + den) / (den * 2))
  return new Intl.NumberFormat(l, {
    style: "currency",
    currency,
    minimumFractionDigits: e,
    maximumFractionDigits: 4,
  }).format(v4 / 10000)
}

/** One printed row: cells of a table or a plain text line. */
export type Row = string[]

export type Layout = {
  title: string
  draft: string
  meta: Row[]
  seller: string[]
  buyer: string[]
  head: Row
  lines: Row[]
  vatHead: Row
  vatRows: Row[]
  totalRow: Row
  notes: string[]
}

/** The text model the PDF prints; tests read this instead of PDF bytes. */
export function layoutOf(
  d: InvoiceDocument,
  h: InvoiceHead,
  draft = true
): Layout {
  const c = COPY[d.locale]
  const m = (n: number) => money(n, d.currency, d.locale)
  const credit = d.kind === "credit_note"
  const meta: Row[] = [
    [c.number, h.number_text],
    [c.date, h.issued_at.slice(0, 10)],
    [
      d.supply_date_kind === "delivery"
        ? c.deliveryDate
        : d.supply_date_kind === "payment"
          ? c.paymentDate
          : c.supplyDate,
      d.supply_date,
    ],
    [c.order, `#${d.order_display_id}`],
  ]
  if (d.original)
    meta.push([
      c.corrects,
      `${d.original.number_text} (${d.original.issued_on})`,
    ])
  if (d.reason) meta.push([c.reason, d.reason])
  const s = d.seller
  const seller = [
    s.name,
    ...s.address_lines,
    ...(s.country ? [s.country.toUpperCase()] : []),
    `${c.vatId}: ${s.vat_id}`,
    ...(s.registration ? [`${c.registration}: ${s.registration}`] : []),
    ...(s.email ? [s.email] : []),
  ]
  return {
    title: credit ? c.creditNote : c.invoice,
    draft: draft ? c.draft : "",
    meta,
    seller,
    buyer: [
      d.buyer.name,
      ...d.buyer.address_lines,
      d.buyer.country_code.toUpperCase(),
    ].filter(Boolean),
    head: [c.description, c.qty, c.unitNet, c.unit, c.rate, c.amount],
    lines: d.lines.map((l) => [
      l.kind === "credit"
        ? `${c.refund} (${ratePct(l.rate_bp, d.locale)})`
        : l.description,
      String(l.quantity),
      netUnitText(l.unit_gross_minor, l.rate_bp, d.currency, d.locale),
      m(l.unit_gross_minor),
      ratePct(l.rate_bp, d.locale),
      m(l.gross_minor),
    ]),
    vatHead: [c.rate, c.net, c.vat, c.gross],
    vatRows: d.vat.map((g) => [
      ratePct(g.rate_bp, d.locale),
      m(g.net_minor),
      m(g.vat_minor),
      m(g.gross_minor),
    ]),
    totalRow: [c.total, m(d.net_minor), m(d.vat_minor), m(d.gross_minor)],
    notes: [
      c.inclVat(d.currency),
      c.netNote,
      ...(d.supply_date_kind === "payment" ? [c.paymentNote] : []),
      ...(draft ? [c.note] : []),
    ],
  }
}

const CP1252_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"
const FALLBACK: Record<string, string> = {
  ł: "l",
  Ł: "L",
  đ: "d",
  Đ: "D",
  ħ: "h",
  Ħ: "H",
  ı: "i",
}

const inWinAnsi = (c: string) => {
  const n = c.codePointAt(0) ?? 0
  return (
    (n >= 0x20 && n <= 0x7e) ||
    (n >= 0xa0 && n <= 0xff) ||
    CP1252_EXTRA.includes(c)
  )
}

/**
 * The built-in Helvetica only has the WinAnsi characters; any other one
 * (Polish, Czech, Romanian, ... names of EU buyers) printed as garbage. Keep
 * what the font has, drop the accents of the rest (Ł -> L), else "?".
 * Applied when drawing only: the stored document keeps the original text.
 */
export function pdfSafe(text: string): string {
  let out = ""
  for (const ch of text.normalize("NFC")) {
    if (inWinAnsi(ch)) out += ch
    else if (FALLBACK[ch]) out += FALLBACK[ch]
    else {
      const base = ch.normalize("NFD").replace(/\p{M}/gu, "")
      out += base && [...base].every(inWinAnsi) ? base : "?"
    }
  }
  return out
}

function safeLayout(l: Layout): Layout {
  const r = (x: string[]) => x.map(pdfSafe)
  return {
    title: pdfSafe(l.title),
    draft: pdfSafe(l.draft),
    meta: l.meta.map(r),
    seller: r(l.seller),
    buyer: r(l.buyer),
    head: r(l.head),
    lines: l.lines.map(r),
    vatHead: r(l.vatHead),
    vatRows: l.vatRows.map(r),
    totalRow: r(l.totalRow),
    notes: r(l.notes),
  }
}

/** Renders the PDF (pdfkit, no external service). Same input, same bytes. */
export async function renderPdf(
  d: InvoiceDocument,
  h: InvoiceHead,
  draft = true
): Promise<Buffer> {
  const lay = safeLayout(layoutOf(d, h, draft))
  const doc = new PDFDocument({
    size: "A4",
    margin: 48,
    info: {
      Title: `${lay.title} ${h.number_text}`,
      Producer: "AutoCommerce",
      Creator: "AutoCommerce",
      CreationDate: new Date(h.issued_at),
    },
  })
  const chunks: Buffer[] = []
  doc.on("data", (b: Buffer) => chunks.push(b))
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)))
    doc.on("error", reject)
  })
  const left = 48
  const right = doc.page.width - 48
  if (lay.draft) {
    doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor("#b45309")
      .text(lay.draft, left, 40)
    doc.fillColor("#000000")
  }
  doc.font("Helvetica-Bold").fontSize(20).text(lay.title, left, 62)
  doc.font("Helvetica").fontSize(9)
  let y = 100
  for (const [k, v] of lay.meta) {
    doc.text(k, left, y, { width: 110 }).text(v, left + 115, y, { width: 200 })
    y += 13
  }
  const topParties = y + 10
  doc.font("Helvetica-Bold").text(COPY[d.locale].seller, left, topParties)
  doc
    .font("Helvetica")
    .text(lay.seller.join("\n"), left, topParties + 13, { width: 230 })
  doc.font("Helvetica-Bold").text(COPY[d.locale].buyer, left + 270, topParties)
  doc
    .font("Helvetica")
    .text(lay.buyer.join("\n"), left + 270, topParties + 13, { width: 230 })
  y = topParties + 13 + Math.max(lay.seller.length, lay.buyer.length) * 12 + 20

  const cols = [
    left,
    left + 175,
    left + 210,
    left + 290,
    left + 370,
    left + 415,
  ]
  const widths = [170, 35, 75, 75, 40, right - (left + 415)]
  const row = (cells: string[], bold = false) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9)
    const h0 = Math.max(
      ...cells.map((t, i) => doc.heightOfString(t, { width: widths[i] }))
    )
    if (y + h0 > doc.page.height - 100) {
      doc.addPage()
      y = 48
    }
    cells.forEach((t, i) =>
      doc.text(t, cols[i], y, {
        width: widths[i],
        align: i === 0 ? "left" : "right",
      })
    )
    y += h0 + 4
    doc
      .moveTo(left, y - 2)
      .lineTo(right, y - 2)
      .strokeColor("#cccccc")
      .stroke()
  }
  row(lay.head, true)
  for (const r of lay.lines) row(r)
  y += 10
  const vc = [left, left + 120, left + 230, left + 340]
  const vw = [110, 100, 100, right - (left + 340)]
  const vrow = (cells: string[], bold = false) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9)
    cells.forEach((t, i) =>
      doc.text(t, vc[i], y, { width: vw[i], align: i === 0 ? "left" : "right" })
    )
    y += 14
  }
  vrow(lay.vatHead, true)
  for (const r of lay.vatRows) vrow(r)
  vrow(lay.totalRow, true)
  y += 10
  doc.font("Helvetica").fontSize(8).fillColor("#444444")
  for (const n of lay.notes) {
    doc.text(n, left, y, { width: right - left })
    y += 12
  }
  doc.end()
  return done
}
