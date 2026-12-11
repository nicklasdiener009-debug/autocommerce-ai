import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../modules/order-ops/service"
import { requireStore, parse, sendError, storeQuery } from "../shared"

/** GET /admin/ac/order-ops/status?store_id — order counts per status for one store (read-only; the capability probe of the control centre). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  if (!(await requireStore(req, res, q.store_id))) return
  try {
    res.json(
      await req.scope
        .resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
        .statusSummary(q.store_id)
    )
  } catch (e) {
    sendError(res, e)
  }
}
