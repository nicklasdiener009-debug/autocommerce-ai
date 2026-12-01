import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  deps,
  intQuery,
  notFound,
  sendError,
  validSupplierId,
} from "../../shared"

/** GET /admin/ac/suppliers/:id/runs[?limit=20]: history, failures included, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  try {
    const runs = await deps(req).store.listRuns(
      { supplier_id: req.params.id },
      intQuery(req.query.limit, 20, 1, 100)
    )
    res.json({
      runs: runs.map(({ quarantine, ...r }) => ({
        ...r,
        quarantine_stored: quarantine.length,
      })),
    })
  } catch (e) {
    sendError(res, e)
  }
}
