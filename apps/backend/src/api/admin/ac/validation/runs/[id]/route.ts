import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { deps, runQuery, sendError } from "../../shared"

/**
 * GET /admin/ac/validation/runs/:id[?store_id]: one run with its check
 * results. With `store_id`, a run of another store (or of no store) answers
 * 404 like an unknown id, as the store-scoped list does (B134-01).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "validation run")
  const query = parse(runQuery, req.query, res)
  if (!query) return
  try {
    const run = await deps(req).store.getRun(id)
    if (query.store_id !== undefined && run.store_id !== query.store_id)
      return notFound(res, "validation run")
    res.json({ run })
  } catch (e) {
    sendError(res, e)
  }
}
