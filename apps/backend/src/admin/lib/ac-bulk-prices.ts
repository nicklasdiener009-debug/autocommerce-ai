/**
 * B148-05: pure helpers for the bulk price screen. The screen only shows what
 * POST /admin/ac/stores/:id/prices/bulk/preview answered; the apply route
 * judges every row again on the server and writes only rows that pass the
 * margin floor. Nothing is applied automatically.
 */
import { seg, type AcRequest } from "./ac-api"

export const BULK_STATUSES = [
  "pass",
  "below_margin_floor",
  "cost_data_missing",
  "approval_required",
  "unknown_sku",
  "invalid_sku",
  "invalid_price",
  "duplicate_sku",
  "unchanged",
] as const
export type BulkStatus = (typeof BULK_STATUSES)[number]

export type BulkRow = {
  line: number
  sku: string | null
  variant_id: string | null
  current_minor: number | null
  new_minor: number | null
  margin_bp: number | null
  floor_bp: number
  status: BulkStatus
  code: string | null
}

export type BulkPreview = {
  rows: BulkRow[]
  summary: { total: number; passing: number }
}

export const bulkPreviewRequest = (store: string, text: string): AcRequest => ({
  method: "POST",
  path: `/admin/ac/stores/${seg(store)}/prices/bulk/preview`,
  body: { text },
})

/**
 * The apply request sends exactly the passing rows of the preview (SKU and
 * price in euro); the server judges them again and skips any that no longer
 * pass. Null when nothing passes.
 */
export function bulkApplyRequest(
  store: string,
  preview: BulkPreview | null
): AcRequest | null {
  const rows = (preview?.rows ?? [])
    .filter((r) => r.status === "pass" && r.sku && r.new_minor)
    .map((r) => ({
      sku: r.sku as string,
      price: ((r.new_minor as number) / 100).toFixed(2),
    }))
  if (!rows.length) return null
  return {
    method: "POST",
    path: `/admin/ac/stores/${seg(store)}/prices/bulk/apply`,
    body: { rows },
  }
}

/** Blocked = would never be applied; shown highlighted (red). */
export const isBlocked = (s: BulkStatus): boolean =>
  s !== "pass" && s !== "unchanged"

export const statusColor = (s: BulkStatus): "green" | "grey" | "red" =>
  s === "pass" ? "green" : s === "unchanged" ? "grey" : "red"

export const statusKey = (s: string): string =>
  (BULK_STATUSES as readonly string[]).includes(s)
    ? `acControl.bulkPrices.status.${s}`
    : "acControl.bulkPrices.status.unknown"
