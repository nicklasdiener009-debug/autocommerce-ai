import type { MedusaRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { liveStoreIds } from "../../../../../../../lib/launch/publish/state"
import {
  BULK_MAX_ROWS,
  parseBulkText,
  type BulkInputRow,
} from "../../../../../../../lib/store-pricing/bulk-prices"
import { launchDeps } from "../../../../launch/shared"

/**
 * Body of the bulk preview and apply routes (B148-05): pasted text or rows.
 * Prices are euro amounts as the store shows them (VAT-inclusive).
 */
export const bulkBody = z
  .strictObject({
    text: z.string().max(64_000).optional(),
    rows: z
      .array(
        z.strictObject({
          sku: z.string().max(64),
          price: z.union([z.string().max(16), z.number()]),
        })
      )
      .max(BULK_MAX_ROWS)
      .optional(),
  })
  .refine((b) => (b.text === undefined) !== (b.rows === undefined), {
    message: "give either text or rows",
  })

export type BulkBody = z.infer<typeof bulkBody>

/** Rows of the body, or the reason they cannot be used (none, too many). */
export function bodyRows(
  b: BulkBody
): BulkInputRow[] | { code: "no_rows" | "too_many_rows"; message: string } {
  const rows = b.rows ?? parseBulkText(b.text ?? "")
  if (rows.length === 0) return { code: "no_rows", message: "no price rows" }
  if (rows.length > BULK_MAX_ROWS)
    return { code: "too_many_rows", message: `at most ${BULK_MAX_ROWS} rows` }
  return rows
}

/**
 * Same rule as POST /admin/ac/stores/:id/prices: a product live in, or
 * linked to, this store needs a price approval for a selling-price change.
 */
export function liveCheck(
  req: MedusaRequest,
  store_id: string,
  sales_channel_id: string | null
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const deps = launchDeps(req)
  return async (product_id: string): Promise<boolean> => {
    const { data } = await query.graph({
      entity: "product",
      fields: ["id", "sales_channels.id"],
      filters: { id: product_id },
    })
    if (
      sales_channel_id &&
      (data as any[]).some((p) =>
        (p.sales_channels ?? []).some((c: any) => c?.id === sales_channel_id)
      )
    )
      return true
    return (await liveStoreIds(deps, product_id)).includes(store_id)
  }
}
