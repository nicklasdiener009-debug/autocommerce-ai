import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ProductValidationError } from "../../../../../../modules/product-validation/errors"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { requireStoreScope, storeQuery } from "../../../launch/shared"
import { deps, sendError } from "../../shared"

/**
 * GET /admin/ac/validation/runs/:id?store_id: one run with its check results.
 * A run is always for one store (product-lifecycle.md 7.2), so the read needs
 * the store it acts for (contract 12): 400 `store_required` without it, and a
 * run of another store, or a run without a store, answers 404 like an unknown
 * id (B122-04).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "validation run")
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  const store_id = requireStoreScope(q, res)
  if (!store_id) return
  try {
    const run = await deps(req).store.getRun(id)
    if (run?.store_id !== store_id) return notFound(res, "validation run")
    res.json({ run })
  } catch (e) {
    if (e instanceof ProductValidationError && e.code === "run_not_found")
      return notFound(res, "validation run")
    sendError(res, e)
  }
}
