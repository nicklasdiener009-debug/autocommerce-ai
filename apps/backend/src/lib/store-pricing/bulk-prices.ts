import { evaluateCostModel } from "../pricing/cost-model"
import { effectiveFloorBp } from "../pricing/margin-floor"
import { marginAt, type ProposalInputs } from "../../modules/pricing/rules"
import { evaluateLineMargin } from "./margin-floor"

/**
 * Bulk store price update preview (B148-05). Pure part: parsing the pasted
 * "SKU,price" rows and judging one row against the margin floor (B130-06,
 * 20 % contribution on the net price excl. VAT; missing cost = breach).
 * Prices are VAT-inclusive euro amounts as the store shows them. Nothing is
 * applied automatically: only rows judged `pass` can be applied, and the
 * apply route judges them again on the server.
 */

export const BULK_MAX_ROWS = 500
const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** 12, 12.5, 12.95 or 12,95 (decimal comma); no thousands separators. */
const PRICE = /^(\d{1,9})(?:[.,](\d{1,2}))?$/

export type BulkInputRow = { sku: string; price: string | number }

export type ParsedRow =
  | { line: number; sku: string; amount_minor: number; problem: null }
  | {
      line: number
      sku: string | null
      amount_minor: null
      problem: "invalid_sku" | "invalid_price" | "duplicate_sku"
    }

export type BulkRowStatus =
  | "pass"
  | "below_margin_floor"
  | "cost_data_missing"
  | "approval_required"
  | "unknown_sku"
  | "invalid_sku"
  | "invalid_price"
  | "duplicate_sku"
  | "unchanged"

export type BulkPreviewRow = {
  line: number
  sku: string | null
  variant_id: string | null
  current_minor: number | null
  new_minor: number | null
  margin_bp: number | null
  floor_bp: number
  status: BulkRowStatus
  /** Why cost data is unusable (cost_data_missing only). */
  code: string | null
}

/** Euro string or number to minor units, or null when not a positive price. */
export function priceToMinor(v: string | number): number | null {
  const s = typeof v === "number" ? String(v) : v.trim()
  if (typeof v === "number" && (!Number.isFinite(v) || v <= 0)) return null
  const m = PRICE.exec(s)
  if (!m) return null
  const minor = Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"))
  return minor > 0 && Number.isSafeInteger(minor) ? minor : null
}

/**
 * Pasted text: one "SKU,price" or "SKU;price" (or tab) row per line; blank
 * lines and a first header line ("sku,price") are skipped. With a decimal
 * comma use ";" or a tab as the separator ("SKU;12,95").
 */
export function parseBulkText(text: string): BulkInputRow[] {
  const rows: BulkInputRow[] = []
  let first = true
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    // Only the first line can be a header ("sku,price"), never "SKU-1,10".
    const header =
      first && /^sku\s*[,;\t]\s*(price|prijs|preis)?\s*$/i.test(line)
    first = false
    if (header) continue
    const sep = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ","
    const at = line.indexOf(sep)
    rows.push(
      at < 0
        ? { sku: line, price: "" }
        : { sku: line.slice(0, at).trim(), price: line.slice(at + 1).trim() }
    )
  }
  return rows
}

/** Validates rows; a SKU's second and later rows are duplicates (never applied). */
export function parseBulkRows(rows: readonly BulkInputRow[]): ParsedRow[] {
  const seen = new Set<string>()
  return rows.map((r, i): ParsedRow => {
    const line = i + 1
    const sku = typeof r.sku === "string" ? r.sku.trim() : ""
    if (!SKU.test(sku))
      return {
        line,
        sku: sku || null,
        amount_minor: null,
        problem: "invalid_sku",
      }
    const amount = priceToMinor(r.price)
    if (amount === null)
      return { line, sku, amount_minor: null, problem: "invalid_price" }
    const key = sku.toUpperCase()
    if (seen.has(key))
      return { line, sku, amount_minor: null, problem: "duplicate_sku" }
    seen.add(key)
    return { line, sku, amount_minor: amount, problem: null }
  })
}

/**
 * Margin of one new price against the floor, on the same rules as checkout
 * (evaluateLineMargin): the price is the VAT-inclusive unit price.
 */
export function judgeBulkPrice(
  amount_minor: number,
  inputs: ProposalInputs,
  now: Date
): Pick<BulkPreviewRow, "status" | "margin_bp" | "floor_bp" | "code"> {
  const floor_bp = effectiveFloorBp(inputs.rule_set?.min_contribution_margin_bp)
  const refusal = evaluateLineMargin(
    {
      variant_id: "bulk",
      unit_price: amount_minor,
      quantity: 1,
      adjustments: [],
      tax_inclusive: true,
    } as Parameters<typeof evaluateLineMargin>[0],
    inputs,
    now
  )
  if (refusal)
    return {
      status: refusal.reason,
      margin_bp: refusal.margin_bp,
      floor_bp: refusal.floor_bp,
      code: refusal.code,
    }
  const margin_bp =
    evaluateCostModel(inputs.cost_model).status === "incomplete"
      ? null
      : marginAt(inputs, amount_minor, now).margin_bp
  return { status: "pass", margin_bp, floor_bp, code: null }
}

export function bulkSummary(rows: readonly BulkPreviewRow[]) {
  const by: Partial<Record<BulkRowStatus, number>> = {}
  for (const r of rows) by[r.status] = (by[r.status] ?? 0) + 1
  return { total: rows.length, passing: by.pass ?? 0, by_status: by }
}
