import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../modules/order-ops/service"
import { requireStore, parse, sendError, storeQuery } from "../shared"

/** GET /admin/ac/order-ops/status?store_id — order counts per status for one store, as `by_status` and as a `statuses` row list (read-only; the capability probe of the control centre). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  if (!(await requireStore(req, res, q.store_id))) return
  try {
    const r = await req.scope
      .resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
      .statusSummary(q.store_id)
    res.json({
      ...r,
      statuses: Object.entries(r.by_status).map(([status, count]) => ({
        status,
        count,
      })),
    })
  } catch (e) {
    sendError(res, e)
  }
}
