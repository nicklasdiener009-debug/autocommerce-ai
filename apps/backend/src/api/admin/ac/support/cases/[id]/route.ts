import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound } from "../../../lifecycle/shared"
import { pathId, sendError, storeScope, support } from "../../shared"

/** GET /admin/ac/support/cases/:id: the case with messages and history; 404 outside the store. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  try {
    res.json({ case: await support(req).getCase(store, id) })
  } catch (e) {
    sendError(res, e)
  }
}
