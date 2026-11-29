import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { validateSupplierConnection } from "../../../../../../lib/supplier/orchestrator/run"
import { deps, notFound, sendError, validSupplierId } from "../../shared"

/** POST /admin/ac/suppliers/:id/validate: connection check, nothing written. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  try {
    res.json({
      check: await validateSupplierConnection(deps(req), req.params.id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
