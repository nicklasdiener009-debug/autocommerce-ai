import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, notFound, sendError } from "../../shared"

/** GET /admin/ac/suppliers/runs/:run_id: the full run report. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!/^ssrun_[A-Za-z0-9]{1,40}$/.test(req.params.run_id ?? ""))
    return notFound(res, "run")
  try {
    const run = await deps(req).store.getRun(req.params.run_id)
    if (!run) return notFound(res, "run")
    res.json({ run })
  } catch (e) {
    sendError(res, e)
  }
}
