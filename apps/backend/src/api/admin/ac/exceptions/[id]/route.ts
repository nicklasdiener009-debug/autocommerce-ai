import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound, parse } from "../../lifecycle/shared"
import { sendError, storeQuery } from "../../finance/shared"
import { exceptions } from "../shared"

/** GET /admin/ac/exceptions/:id?store_id — one exception with its history. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "exception")
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json({ exception: await exceptions(req).getException(id, q.store_id) })
  } catch (e) {
    sendError(res, e)
  }
}
