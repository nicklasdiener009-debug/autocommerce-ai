import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { reconcileSupplierOrder } from "../../../../../../workflows/supplier-orders/flows"
import { parse, requireUser, routeId, sendError, storeBody } from "../../shared"

/** POST /admin/ac/supplier-orders/:id/reconcile {store_id} — resolve an uncertain submission (admin user). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    res.json(
      await reconcileSupplierOrder(req.scope, {
        supplier_order_id: id,
        store_id: body.store_id,
        actor,
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
