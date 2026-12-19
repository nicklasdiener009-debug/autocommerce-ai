import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { validateSupplierConnection } from "../../../../../../lib/supplier/orchestrator/run"
import {
  deps,
  notFound,
  sendError,
  supplierWarnings,
  validSupplierId,
} from "../../shared"

/** POST /admin/ac/suppliers/:id/validate: connection check, nothing written. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  try {
    const d = deps(req)
    const check = await validateSupplierConnection(d, req.params.id)
    const s = await d.ports.registry.getSupplier(req.params.id)
    res.json({ check, warnings: s ? supplierWarnings(s) : [] })
  } catch (e) {
    sendError(res, e)
  }
}
