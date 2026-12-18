import { MedusaError } from "@medusajs/framework/utils"
import { bigSum, toSafe } from "./bigsum"
import { csvInteger, csvText, entriesCsv } from "./csv"
import type { LedgerEntry } from "./types"

/**
 * Monthly accountant export (B135-01). Pure: ledger entries in, a set of CSV
 * files out. Money stays integer minor units. Entries carry ids, codes and
 * amounts only, so no personal data is exported. Invoices, credit notes and
 * VAT by country come from the VAT stack (task/B119-04-eu-vat-oss) which is
 * not merged yet: those files are written header-only with a placeholder
 * note until it is.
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
const PLACEHOLDER_NOTE =
  "placeholder: VAT stack (task/B119-04-eu-vat-oss) not merged; no rows exported"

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
  const files: ExportFiles = {
    "entries.csv": entriesCsv(entries),
    "refunds.csv": entriesCsv(refunds),
    "ledger-totals.csv": totalsCsv(totals),
    "invoices.csv": header(INVOICE_COLUMNS),
    "credit-notes.csv": header(CREDIT_NOTE_COLUMNS),
    "vat-by-country.csv": header(VAT_COLUMNS),
  }
  files["manifest.txt"] =
    [
      `store_id=${input.store_id}`,
      `month=${input.month}`,
      `period=[${from.toISOString()},${to.toISOString()})`,
      `entries=${entries.length}`,
      `reconciled=${totals.reconciled}`,
      `invoices.csv: ${PLACEHOLDER_NOTE}`,
      `credit-notes.csv: ${PLACEHOLDER_NOTE}`,
      `vat-by-country.csv: ${PLACEHOLDER_NOTE}`,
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
