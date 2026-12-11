import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { ledger, sendError, storeQuery } from "../../shared"

/** GET /admin/ac/finance/reconciliations/:id?store_id — a run with its discrepancies. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "reconciliation run")
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json({ run: await ledger(req).getRun(id, q.store_id) })
  } catch (e) {
    sendError(res, e)
  }
}
