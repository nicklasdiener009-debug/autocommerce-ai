import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound } from "../../lifecycle/shared"
import { pathId, privacy, sendError, storeScope } from "../shared"

/** GET /admin/ac/privacy-requests/:id: the request, its contact and history; 404 outside the store. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  try {
    res.json({ request: await privacy(req).getRequest(store, id) })
  } catch (e) {
    sendError(res, e)
  }
}
