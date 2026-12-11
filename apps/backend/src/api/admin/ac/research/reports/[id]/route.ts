import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  renderReportText,
  type ReportBody,
} from "../../../../../../lib/research/report"
import { deps, sendError, validId } from "../../shared"

/**
 * GET /admin/ac/research/reports/:id[?format=text]: the stored JSON and its
 * rendering, every value next to its evidence class.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id
  if (!validId(res, id, "report")) return
  const format = req.query.format
  if (format !== undefined && format !== "json" && format !== "text") {
    res
      .status(400)
      .json({ code: "invalid_request", message: "format: json or text" })
    return
  }
  try {
    const r = await deps(req).store.getReport(id)
    if (!r) {
      res.status(404).json({ code: "not_found", message: "report not found" })
      return
    }
    const text = renderReportText(r.body_json as unknown as ReportBody)
    if (format === "text") {
      res.setHeader("content-type", "text/plain; charset=utf-8")
      res.setHeader("x-content-type-options", "nosniff")
      res.send(text)
      return
    }
    res.json({ report: r, rendered: text })
  } catch (e) {
    sendError(res, e)
  }
}
