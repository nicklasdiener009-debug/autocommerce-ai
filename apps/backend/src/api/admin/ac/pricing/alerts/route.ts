import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../workflows/pricing/store-prices"
import { alertsQuery, parse, sendError } from "../shared"

/** GET /admin/ac/pricing/alerts?store_id&status&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(alertsQuery, req.query, res)
  if (!q) return
  try {
    await resolveStorePrices(req.scope).store(q.store_id)
    res.json({
      alerts: await pricingService(req.scope).listAlerts(q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
