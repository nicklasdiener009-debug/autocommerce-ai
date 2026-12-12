import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { requireStoreScope, storeQuery } from "../../../launch/shared"
import { ROUTE_ID, parse } from "../../../lifecycle/shared"
import { analytics, reportView, sendError } from "../../shared"

const reportNotFound = (res: MedusaResponse) =>
  res.status(404).json({
    code: "report_not_found",
    message: "measurement report not found",
  })

/**
 * GET /admin/ac/measurement/reports/:id?store_id (required, contract 12):
 * one stored report, as stored. Another store's report is 404 like an
 * unknown one (AG-015-08c).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return void reportNotFound(res)
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  const store_id = requireStoreScope(q, res)
  if (!store_id) return
  try {
    const report = await analytics(req).getReport(id)
    if (report.store_id !== store_id) return void reportNotFound(res)
    res.json({ report: reportView(report) })
  } catch (e) {
    sendError(res, e)
  }
}
