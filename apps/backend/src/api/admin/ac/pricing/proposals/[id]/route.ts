import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { previewProposal } from "../../../../../../workflows/pricing/propose"
import { parse, routeId, sendError, storeQuery } from "../../shared"

/**
 * GET /admin/ac/pricing/proposals/:id?store_id — the proposal, its stored
 * preview, the store price now and whether an apply would conflict (dry run).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = routeId(req, res, "id")
  if (!id) return
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json(await previewProposal(req.scope, q.store_id, id))
  } catch (e) {
    sendError(res, e)
  }
}
