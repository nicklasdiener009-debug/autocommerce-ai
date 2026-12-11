import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  parse,
  postPurchaseService,
  routeId,
  sendError,
  storeQuery,
} from "../../shared"

/** GET /admin/ac/post-purchase/returns/:id?store_id — with its transition history. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = routeId(req, res, "id", "return")
  if (!id) return
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      return_request: await postPurchaseService(req).getReturn(id, q.store_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
