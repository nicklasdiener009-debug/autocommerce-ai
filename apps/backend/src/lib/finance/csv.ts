import { MedusaError } from "@medusajs/framework/utils"
import type { LedgerEntry } from "./types"

/**
 * CSV export of ledger entries (commerce-operations.md 4.7): RFC 4180
 * (CRLF line ends, fields with a comma, quote, CR or LF quoted, quotes
 * doubled) and spreadsheet-injection safe: a text cell that starts with `=`,
 * `+`, `-`, `@`, a tab or a carriage return gets a leading `'`. The integer
 * amount column is written as a validated number, so a negative amount stays
 * a number (`-500`, never a formula). Only IDs, codes, amounts and times:
 * no personal data is stored in an entry, so none can be exported.
 */
export const CSV_COLUMNS = [
  "id",
  "store_id",
  "order_id",
  "supplier_order_id",
  "refund_request_id",
  "kind",
  "amount_minor",
  "currency",
  "status",
  "source",
  "source_ref",
  "idempotency_key",
  "corrects_entry_id",
  "occurred_at",
  "recorded_at",
  "recorded_by",
] as const

const DANGEROUS = /^[=+\-@\t\r]/

export function csvText(value: string | null | undefined): string {
  let s = value ?? ""
  if (DANGEROUS.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function csvInteger(value: number): string {
  if (!Number.isSafeInteger(value))
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "csv: amount is not a safe integer"
    )
  return String(value)
}

export function entryRow(e: LedgerEntry): string {
  return [
    csvText(e.id),
    csvText(e.store_id),
    csvText(e.order_id),
    csvText(e.supplier_order_id),
    csvText(e.refund_request_id),
    csvText(e.kind),
    csvInteger(e.amount_minor),
    csvText(e.currency),
    csvText(e.status),
    csvText(e.source),
    csvText(e.source_ref),
    csvText(e.idempotency_key),
    csvText(e.corrects_entry_id),
    csvText(e.occurred_at.toISOString()),
    csvText(e.recorded_at.toISOString()),
    csvText(e.recorded_by),
  ].join(",")
}

export function entriesCsv(entries: readonly LedgerEntry[]): string {
  return [CSV_COLUMNS.join(","), ...entries.map(entryRow)].join("\r\n") + "\r\n"
}
