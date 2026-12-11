import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../workflows/pricing/store-prices"
import { historyQuery, parse, sendError } from "../shared"

/** GET /admin/ac/pricing/history?store_id&variant_id&limit&offset — applied changes, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(historyQuery, req.query, res)
  if (!q) return
  try {
    await resolveStorePrices(req.scope).store(q.store_id)
    res.json({
      history: await pricingService(req.scope).listHistory(q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
