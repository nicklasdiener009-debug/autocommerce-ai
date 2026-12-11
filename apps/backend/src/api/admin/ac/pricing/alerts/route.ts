import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { pricingService } from "../../../../../workflows/pricing/store-prices"
import { alertsQuery, parse, sendError } from "../shared"

/** GET /admin/ac/pricing/alerts?store_id&status&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(alertsQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      alerts: await pricingService(req.scope).listAlerts(q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
