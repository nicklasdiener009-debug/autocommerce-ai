import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { researchExport } from "../../../../../lib/supplier/quality/export"
import { deps, intQuery, sendError, validSupplierId } from "../shared"

/**
 * GET /admin/ac/suppliers/research-export[?supplier_id&limit]: read-only JSON
 * for later product research. No customer data; nothing calls an AI model.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.query.supplier_id
  if (sid !== undefined && !validSupplierId(sid)) {
    res
      .status(400)
      .json({ code: "invalid_request", message: "supplier_id: invalid" })
    return
  }
  try {
    res.json(
      await researchExport(deps(req), {
        supplier_id: sid as string | undefined,
        limit: intQuery(req.query.limit, 5000, 1, 5000),
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
