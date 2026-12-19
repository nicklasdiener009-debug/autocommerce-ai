import { MedusaError } from "@medusajs/framework/utils"
import { bigSum, toSafe } from "./bigsum"
import { csvInteger, csvText, entriesCsv } from "./csv"
import type { LedgerEntry } from "./types"
import {
  ossFlagForDispatch,
  type DropshipTransport,
  type VatScheme,
} from "../invoicing/vat-scheme"

/**
 * Monthly accountant export (B135-01). Pure: ledger entries in, a set of CSV
 * files out. Money stays integer minor units. Entries carry ids, codes and
 * amounts only, so no personal data is exported. Invoices, credit notes and
 * VAT by country are built from the issued invoicing documents (B157-07,
 * read-only); credit notes carry negative amounts. The oss columns follow
 * LEGAL_SELLER_VAT_SCHEME (lib/invoicing/vat-scheme.ts, B162-05); while the
 * owner has not decided, a cross-border row is "review", never assumed.
 */
export const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/** Half-open period [from, to) in UTC for `YYYY-MM`. */
export function monthRange(month: string): { from: Date; to: Date } {
  const m = MONTH.exec(month)
  if (!m)
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "month must be YYYY-MM"
    )
  const y = Number(m[1])
  const mo = Number(m[2])
  return {
    from: new Date(Date.UTC(y, mo - 1, 1)),
    to: new Date(Date.UTC(y, mo, 1)),
  }
}

export const REFUND_KINDS = ["customer_refund_ref", "supplier_refund"] as const

/** The slice of an issued invoice or credit note the export reads. */
export type ExportDocument = {
  series: "invoice" | "credit_note"
  number_text: string
  order_id: string
  issued_at: string | Date
  currency: string
  gross_minor: number
  /**
   * B178-02: dispatch country per item line (lib/invoicing/dispatch.ts);
   * absent = own stock, dispatched from the seller's country.
   */
  dispatch_countries?: (string | null)[]
  document: {
    net_minor: number
    vat_minor: number
    gross_minor: number
    vat: {
      rate_bp: number
      net_minor: number
      vat_minor: number
      gross_minor: number
    }[]
    buyer: { country_code: string }
    seller: { country: string }
    original?: { number_text: string }
  }
}

const iso = (d: string | Date) => new Date(d).toISOString()
const row = (cells: string[]) => cells.join(",") + "\r\n"

function documentFiles(
  docs: readonly ExportDocument[],
  from: Date,
  to: Date,
  scheme: VatScheme | null,
  transport: DropshipTransport | null
) {
  const inPeriod = docs
    .filter((d) => {
      const t = new Date(d.issued_at)
      return t >= from && t < to
    })
    .sort((a, b) => a.number_text.localeCompare(b.number_text))
  let invoices = header(INVOICE_COLUMNS)
  let credits = header(CREDIT_NOTE_COLUMNS)
  const groups = new Map<
    string,
    {
      country: string
      rate_bp: number
      currency: string
      net: bigint
      vat: bigint
      gross: bigint
      oss: string
    }
  >()
  for (const d of inPeriod) {
    const doc = d.document
    const amounts = [
      csvText(d.currency),
      csvInteger(doc.net_minor),
      csvInteger(doc.vat_minor),
      csvInteger(doc.gross_minor),
    ]
    if (d.series === "invoice")
      invoices += row([
        csvText(d.number_text),
        csvText(d.order_id),
        iso(d.issued_at),
        ...amounts,
      ])
    else
      credits += row([
        csvText(d.number_text),
        csvText(doc.original?.number_text ?? ""),
        csvText(d.order_id),
        iso(d.issued_at),
        ...amounts,
      ])
    const country = doc.buyer.country_code.toUpperCase()
    const oss = ossFlagForDispatch(
      country,
      doc.seller.country ?? "",
      scheme,
      d.dispatch_countries,
      transport
    )
    for (const g of doc.vat) {
      // B178-02: the OSS flag is part of the key, so rows with different
      // declaration routes are never summed into one.
      const k = `${country}\u0000${g.rate_bp}\u0000${d.currency}\u0000${oss}`
      const cur = groups.get(k) ?? {
        country,
        rate_bp: g.rate_bp,
        currency: d.currency,
        net: 0n,
        vat: 0n,
        gross: 0n,
        oss,
      }
      cur.net += BigInt(g.net_minor)
      cur.vat += BigInt(g.vat_minor)
      cur.gross += BigInt(g.gross_minor)
      groups.set(k, cur)
    }
  }
  let vat = header(VAT_COLUMNS)
  for (const g of [...groups.values()].sort((a, b) =>
    `${a.country}${a.currency}${String(a.rate_bp).padStart(6, "0")}${a.oss}`.localeCompare(
      `${b.country}${b.currency}${String(b.rate_bp).padStart(6, "0")}${b.oss}`
    )
  ))
    vat += row([
      csvText(g.country),
      csvInteger(g.rate_bp),
      csvText(g.currency),
      g.net.toString(),
      g.vat.toString(),
      g.gross.toString(),
      g.oss,
      g.oss === "no" ? "" : csvText(g.country),
    ])
  return { invoices, credits, vat, count: inPeriod.length }
}

export const INVOICE_COLUMNS = [
  "invoice_number",
  "order_id",
  "issued_at",
  "currency",
  "net_minor",
  "vat_minor",
  "gross_minor",
] as const
export const CREDIT_NOTE_COLUMNS = [
  "credit_note_number",
  "invoice_number",
  "order_id",
  "issued_at",
  "currency",
  "net_minor",
  "vat_minor",
  "gross_minor",
] as const
export const VAT_COLUMNS = [
  "country",
  "rate_bp",
  "currency",
  "net_minor",
  "vat_minor",
  "gross_minor",
  "oss",
  "oss_member_state",
] as const
export const TOTALS_COLUMNS = [
  "row",
  "kind",
  "status",
  "currency",
  "entries",
  "amount_minor",
] as const

const header = (cols: readonly string[]) => cols.join(",") + "\r\n"

export type Totals = {
  rows: {
    kind: string
    status: string
    currency: string
    entries: number
    amount_minor: string
  }[]
  /** Grand total per currency, computed independently of `rows`. */
  grand: { currency: string; entries: number; amount_minor: string }[]
  reconciled: boolean
}

export function ledgerTotals(entries: readonly LedgerEntry[]): Totals {
  const groups = new Map<string, LedgerEntry[]>()
  for (const e of entries) {
    const k = `${e.currency}\u0000${e.kind}\u0000${e.status}`
    groups.set(k, [...(groups.get(k) ?? []), e])
  }
  const rows = [...groups.entries()]
    .map(([k, list]) => {
      const [currency, kind, status] = k.split("\u0000")
      return {
        kind,
        status,
        currency,
        entries: list.length,
        sum: bigSum(list.map((e) => e.amount_minor)),
      }
    })
    .sort((a, b) =>
      `${a.currency}${a.kind}${a.status}`.localeCompare(
        `${b.currency}${b.kind}${b.status}`
      )
    )
  const currencies = [...new Set(entries.map((e) => e.currency))].sort()
  const grand = currencies.map((currency) => {
    const list = entries.filter((e) => e.currency === currency)
    return {
      currency,
      entries: list.length,
      sum: bigSum(list.map((e) => e.amount_minor)),
    }
  })
  const reconciled = grand.every(
    (g) =>
      g.sum ===
        bigSum(
          rows.filter((r) => r.currency === g.currency).map((r) => r.sum)
        ) &&
      g.entries ===
        rows
          .filter((r) => r.currency === g.currency)
          .reduce((n, r) => n + r.entries, 0)
  )
  return {
    rows: rows.map((r) => ({
      kind: r.kind,
      status: r.status,
      currency: r.currency,
      entries: r.entries,
      amount_minor: r.sum.toString(),
    })),
    grand: grand.map((g) => ({
      currency: g.currency,
      entries: g.entries,
      amount_minor: g.sum.toString(),
    })),
    reconciled,
  }
}

function totalsCsv(t: Totals): string {
  const lines = [header(TOTALS_COLUMNS).trimEnd()]
  for (const r of t.rows)
    lines.push(
      [
        "group",
        csvText(r.kind),
        csvText(r.status),
        csvText(r.currency),
        csvInteger(r.entries),
        r.amount_minor,
      ].join(",")
    )
  for (const g of t.grand)
    lines.push(
      [
        "reconciliation",
        "ALL",
        "ALL",
        csvText(g.currency),
        csvInteger(g.entries),
        g.amount_minor,
      ].join(",")
    )
  lines.push(
    [
      "check",
      "groups_sum_equals_entries",
      "",
      "",
      "",
      t.reconciled ? "OK" : "MISMATCH",
    ].join(",")
  )
  return lines.join("\r\n") + "\r\n"
}

export type ExportFiles = Record<string, string>

export function buildAccountantExport(input: {
  store_id: string
  month: string
  entries: readonly LedgerEntry[]
  /** Issued invoices and credit notes of the store (filtered to the month here). */
  documents?: readonly ExportDocument[]
  /** LEGAL_SELLER_VAT_SCHEME (vat-scheme.ts); null = undecided. */
  vat_scheme?: VatScheme | null
  /** DROPSHIP_TRANSPORT_BY (vat-scheme.ts); null = undecided. */
  dropship_transport?: DropshipTransport | null
}): { files: ExportFiles; totals: Totals } {
  const { from, to } = monthRange(input.month)
  const entries = input.entries.filter(
    (e) =>
      e.store_id === input.store_id &&
      e.occurred_at >= from &&
      e.occurred_at < to
  )
  for (const e of entries) {
    if (toSafe(BigInt(e.amount_minor)) === null)
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "unsafe amount")
  }
  const totals = ledgerTotals(entries)
  const refunds = entries.filter((e) =>
    (REFUND_KINDS as readonly string[]).includes(e.kind)
  )
  const docs = documentFiles(
    input.documents ?? [],
    from,
    to,
    input.vat_scheme ?? null,
    input.dropship_transport ?? null
  )
  const files: ExportFiles = {
    "entries.csv": entriesCsv(entries),
    "refunds.csv": entriesCsv(refunds),
    "ledger-totals.csv": totalsCsv(totals),
    "invoices.csv": docs.invoices,
    "credit-notes.csv": docs.credits,
    "vat-by-country.csv": docs.vat,
  }
  files["manifest.txt"] =
    [
      `store_id=${input.store_id}`,
      `month=${input.month}`,
      `period=[${from.toISOString()},${to.toISOString()})`,
      `entries=${entries.length}`,
      `reconciled=${totals.reconciled}`,
      `documents=${docs.count}`,
      `vat_scheme=${input.vat_scheme ?? "undecided"}`,
      `dropship_transport=${input.dropship_transport ?? "undecided"}`,
      "vat-by-country.csv: oss=no domestic, yes OSS Union scheme (member state of consumption in oss_member_state), not_registered cross-border without OSS (VAT owed in that country), review scheme undecided, non-EU, unknown dispatch country or dropship transport undecided, local_registration domestic supply in that country (goods dispatched there or supplier-carried dropship: VAT registration there, not OSS), import_review goods dispatched from outside the EU (import VAT or IOSS)",
    ].join("\r\n") + "\r\n"
  return { files, totals }
}

// ----- minimal ZIP (stored, no compression) --------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function zipStored(files: ExportFiles): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8")
    const data = Buffer.from(text, "utf8")
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    parts.push(local, nameBuf, data)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x0800, 8)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(data.length, 20)
    cen.writeUInt32LE(data.length, 24)
    cen.writeUInt16LE(nameBuf.length, 28)
    cen.writeUInt32LE(offset, 42)
    central.push(cen, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cd, end])
}
