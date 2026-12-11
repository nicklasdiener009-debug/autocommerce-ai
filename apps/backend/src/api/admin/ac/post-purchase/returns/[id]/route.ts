import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  parseScoped,
  postPurchaseService,
  routeId,
  sendError,
  storeQuery,
} from "../../shared"

/** GET /admin/ac/post-purchase/returns/:id?store_id — with its transition history. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = routeId(req, res, "id", "return")
  if (!id) return
  const q = await parseScoped(storeQuery, req.query, req, res)
  if (!q) return
  try {
    res.json({
      return_request: await postPurchaseService(req).getReturn(id, q.store_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
