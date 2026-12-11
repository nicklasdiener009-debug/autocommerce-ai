import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { syncShipmentsFromSupplier } from "../../../../../../workflows/supplier-orders/flows"
import { parse, requireUser, routeId, sendError, storeBody } from "../../shared"

/** POST /admin/ac/supplier-orders/:id/sync {store_id} — pull fulfilments and tracking from the connector (admin user). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    res.json(
      await syncShipmentsFromSupplier(req.scope, {
        supplier_order_id: id,
        store_id: body.store_id,
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
