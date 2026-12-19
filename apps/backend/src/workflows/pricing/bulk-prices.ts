import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  bulkSummary,
  judgeBulkPrice,
  parseBulkRows,
  type BulkInputRow,
  type BulkPreviewRow,
} from "../../lib/store-pricing/bulk-prices"
import { effectiveFloorBp } from "../../lib/pricing/margin-floor"
import { PricingError } from "../../modules/pricing/errors"
import { resolveCostSource } from "./cost-source"
import { resolveStorePrices, type Resolver } from "./store-prices"

/**
 * Bulk store price preview (B148-05), I/O part. Every row is judged on the
 * server from the store's own data: the SKU's variant, the store's current
 * price, whether the product is live in the store (then a price change needs
 * a price approval, as POST /admin/ac/stores/:id/prices) and the margin at
 * the new price against the floor with the store's cost data. Read-only.
 */
export type IsLive = (product_id: string) => Promise<boolean>

export async function previewBulkPrices(
  container: Resolver,
  input: {
    store_id: string
    rows: readonly BulkInputRow[]
    isLive: IsLive
    now?: Date
  }
): Promise<{
  rows: BulkPreviewRow[]
  summary: ReturnType<typeof bulkSummary>
}> {
  const now = input.now ?? new Date()
  const prices = resolveStorePrices(container)
  const store = await prices.store(input.store_id)
  const parsed = parseBulkRows(input.rows)
  const skus = [
    ...new Set(
      parsed.filter((r) => r.problem === null).map((r) => r.sku as string)
    ),
  ]
  const variants = new Map<string, { id: string; product_id: string }>()
  if (skus.length) {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
      graph(q: unknown): Promise<{ data: any[] }>
    }
    const { data } = await query.graph({
      entity: "variant",
      fields: ["id", "sku", "product_id"],
      filters: { sku: skus },
    })
    for (const v of data)
      if (typeof v?.sku === "string" && v.id && v.product_id)
        variants.set(v.sku, { id: v.id, product_id: v.product_id })
  }
  const source = resolveCostSource(container)
  const live = new Map<string, boolean>()
  const floor_bp = effectiveFloorBp()
  const rows: BulkPreviewRow[] = []
  for (const p of parsed) {
    const base: BulkPreviewRow = {
      line: p.line,
      sku: p.sku,
      variant_id: null,
      current_minor: null,
      new_minor: p.amount_minor,
      margin_bp: null,
      floor_bp,
      status: "pass",
      code: null,
    }
    if (p.problem) {
      rows.push({ ...base, status: p.problem })
      continue
    }
    const v = variants.get(p.sku)
    if (!v) {
      rows.push({ ...base, status: "unknown_sku" })
      continue
    }
    const row: BulkPreviewRow = {
      ...base,
      variant_id: v.id,
      current_minor: await prices.read(store.id, v.id, null),
    }
    if (!live.has(v.product_id))
      live.set(v.product_id, await input.isLive(v.product_id))
    if (live.get(v.product_id)) {
      rows.push({ ...row, status: "approval_required" })
      continue
    }
    if (row.current_minor === p.amount_minor) {
      rows.push({ ...row, status: "unchanged" })
      continue
    }
    try {
      const { inputs } = await source.derive(store, v.id, undefined)
      rows.push({ ...row, ...judgeBulkPrice(p.amount_minor, inputs, now) })
    } catch (e) {
      if (!(e instanceof PricingError)) throw e
      rows.push({ ...row, status: "cost_data_missing", code: e.code })
    }
  }
  return { rows, summary: bulkSummary(rows) }
}
