import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ceo, parse, sendError, storeQuery, scoped } from "../../shared"

/** GET /admin/ac/commerce-ceo/cycles/:id?store_id: one cycle with its step log; 404 outside the store. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  try {
    res.json({ cycle: await ceo(req).getCycle(req.params.id, q.store_id) })
  } catch (e) {
    sendError(res, e)
  }
}
