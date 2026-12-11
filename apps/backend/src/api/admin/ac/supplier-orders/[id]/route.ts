import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { supplierOrders } from "../../../../../workflows/supplier-orders/steps"
import { parse, routeId, sendError, storeQuery } from "../shared"

/** GET /admin/ac/supplier-orders/:id?store_id — one supplier order with its items. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = routeId(req, res, "id")
  if (!id) return
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      supplier_order: await supplierOrders(req.scope).getSupplierOrder(
        id,
        q.store_id
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
