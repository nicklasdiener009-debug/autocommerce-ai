import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { supplierOrders } from "../../../../../../../workflows/supplier-orders/steps"
import { parse, routeId, sendError, storeQuery } from "../../../shared"

/**
 * GET /admin/ac/supplier-orders/orders/:order_id/trace?store_id —
 * traceability (contract 4.4): supplier orders, items, transitions,
 * governance answers, submissions, shipments and status events.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      trace: await supplierOrders(req.scope).getTrace(order_id, q.store_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
