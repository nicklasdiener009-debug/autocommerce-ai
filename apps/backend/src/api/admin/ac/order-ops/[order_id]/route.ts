import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../modules/order-ops/service"
import { requireStore, parse, routeId, sendError, storeQuery } from "../shared"

/** GET /admin/ac/order-ops/:order_id?store_id — status, transitions and notices of one order (404 in another store). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  if (!(await requireStore(req, res, q.store_id))) return
  try {
    res.json(
      await req.scope
        .resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
        .history(order_id, q.store_id)
    )
  } catch (e) {
    sendError(res, e)
  }
}
