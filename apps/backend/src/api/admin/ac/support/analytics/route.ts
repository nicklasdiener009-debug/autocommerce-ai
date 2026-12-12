import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadSupportAnalytics } from "../../../../../lib/support/analytics"
import { parse } from "../../lifecycle/shared"
import { analyticsQuery, sendError, storeScope, support } from "../shared"

/**
 * GET /admin/ac/support/analytics[?from&to]: counts, rates and durations of
 * the store's cases created in [from, to) (AG-010-02 analytics). Defaults
 * to the last 30 days; the window is at most 366 days. The output holds no
 * text, address, order id or admin id.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const window = parse(analyticsQuery, req.query, res)
  if (!window) return
  try {
    res.json({
      analytics: await loadSupportAnalytics(support(req), store, window),
    })
  } catch (e) {
    sendError(res, e)
  }
}
