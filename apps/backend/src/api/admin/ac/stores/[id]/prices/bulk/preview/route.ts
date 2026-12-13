import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { PricingError } from "../../../../../../../../modules/pricing/errors"
import { previewBulkPrices } from "../../../../../../../../workflows/pricing/bulk-prices"
import { ROUTE_ID, notFound, parse } from "../../../../../lifecycle/shared"
import {
  launchDeps,
  requireUser,
  sendError,
} from "../../../../../launch/shared"
import { bodyRows, bulkBody, liveCheck } from "../shared"

/**
 * POST /admin/ac/stores/:id/prices/bulk/preview {text | rows} (B148-05):
 * read-only. For each "SKU,price" row: the variant, the current store price,
 * the new price, the margin at the new price and the floor (20 %, B130-06),
 * and a status. Only `pass` rows can be applied (bulk/apply judges again).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  if (!(await requireUser(req, res))) return
  const input = parse(bulkBody, req.body, res)
  if (!input) return
  const rows = bodyRows(input)
  if (!Array.isArray(rows)) {
    res.status(400).json(rows)
    return
  }
  try {
    const store = await launchDeps(req).stores.getStore(sid)
    res.json(
      await previewBulkPrices(req.scope, {
        store_id: sid,
        rows,
        isLive: liveCheck(req, sid, store.sales_channel_id ?? null),
      })
    )
  } catch (e) {
    if (e instanceof PricingError) {
      res.status(e.status).json({ code: e.code, message: e.message })
      return
    }
    sendError(res, e)
  }
}
