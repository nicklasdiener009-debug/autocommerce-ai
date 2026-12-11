import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { supplierOrders } from "../../../../../../workflows/supplier-orders/steps"
import { parse, requireUser, routeId, sendError, storeBody } from "../../shared"

/** POST /admin/ac/supplier-orders/:id/reset {store_id} — blocked_by_policy back to draft (admin user). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    res.json({
      supplier_order: await supplierOrders(req.scope).resetBlocked({
        supplier_order_id: id,
        store_id: body.store_id,
        actor,
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
