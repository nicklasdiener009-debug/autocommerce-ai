import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound } from "../../../lifecycle/shared"
import { deps, sendError } from "../../shared"

/** GET /admin/ac/validation/runs/:id: one run with its check results. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "validation run")
  try {
    res.json({ run: await deps(req).store.getRun(id) })
  } catch (e) {
    sendError(res, e)
  }
}
