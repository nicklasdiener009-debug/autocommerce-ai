import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { resolveCompetitorSource } from "../../../../../workflows/pricing/competitors"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../workflows/pricing/store-prices"
import { observationsQuery, parse, sendError } from "../shared"

/**
 * GET /admin/ac/pricing/competitors?store_id&variant_id&limit — the
 * competitor source status (`unavailable` by default) and the recorded
 * observations, each with `kind` (`simulation` or `live`).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(observationsQuery, req.query, res)
  if (!q) return
  try {
    await resolveStorePrices(req.scope).store(q.store_id)
    const source = resolveCompetitorSource(req.scope)
    res.json({
      source: { id: source.id, status: source.status },
      observations: await pricingService(req.scope).listObservations(q),
    })
  } catch (e) {
    sendError(res, e)
  }
}
