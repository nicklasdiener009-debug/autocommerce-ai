import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ceo, parse, sendError, storeQuery, scoped } from "../../shared"

/** GET /admin/ac/commerce-ceo/decisions/:id?store_id: one decision; 404 outside the store. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  try {
    res.json({
      decision: await ceo(req).getDecision(req.params.id, q.store_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
