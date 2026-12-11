import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ORDER_OPS_MODULE } from "../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../modules/order-ops/service"
import { requireStore, listQuery, parse, sendError } from "./shared"

/** GET /admin/ac/order-ops?store_id&status&limit&offset — order operations of one store, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(listQuery, req.query, res)
  if (!q) return
  if (!(await requireStore(req, res, q.store_id))) return
  try {
    const r = await req.scope
      .resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
      .list(
        { store_id: q.store_id, status: q.status },
        { limit: q.limit, offset: q.offset }
      )
    res.json({ ...r, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}
