import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { supplierMetrics } from "../../../../../../lib/supplier/orchestrator/metrics"
import {
  deps,
  intQuery,
  notFound,
  sendError,
  validSupplierId,
} from "../../shared"

/** GET /admin/ac/suppliers/:id/metrics[?window_days=30]: reliability; null = no data. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!validSupplierId(req.params.id)) return notFound(res)
  try {
    const d = deps(req)
    const s = await d.ports.registry.getSupplier(req.params.id)
    if (!s) return notFound(res)
    res.json({
      metrics: await supplierMetrics(
        d,
        s,
        intQuery(req.query.window_days, 30, 1, 365)
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
