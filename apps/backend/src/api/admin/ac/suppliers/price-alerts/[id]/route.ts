import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  decisionBody,
  deps,
  notFound,
  parseBody,
  sendError,
} from "../../shared"

/**
 * POST /admin/ac/suppliers/price-alerts/:id { decision: accept | reject }.
 * Supplier cost only: selling prices are never changed by the pipeline.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!ROUTE_ID.test(req.params.id ?? "")) return notFound(res, "alert")
  const body = parseBody(decisionBody, req, res)
  if (!body) return
  try {
    const alert = await deps(req).ports.offers.acknowledgePriceAlert(
      req.params.id,
      body.decision
    )
    if (!alert) return notFound(res, "alert")
    res.json({ alert })
  } catch (e) {
    sendError(res, e)
  }
}
