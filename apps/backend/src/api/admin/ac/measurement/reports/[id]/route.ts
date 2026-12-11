import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID } from "../../../lifecycle/shared"
import { analytics, reportView, sendError } from "../../shared"

/** GET /admin/ac/measurement/reports/:id: one stored report, as stored. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) {
    res
      .status(404)
      .json({
        code: "report_not_found",
        message: "measurement report not found",
      })
    return
  }
  try {
    res.json({ report: reportView(await analytics(req).getReport(id)) })
  } catch (e) {
    sendError(res, e)
  }
}
