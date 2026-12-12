import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  getStoreOrder,
  storeView,
} from "../../../../../../../workflows/store-registry"
import { pathId, sendError } from "../../../shared"

/** GET /admin/ac/store-registry/:id/orders/:order_id — another store's order is 404. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const order_id = pathId(req, res, "order_id")
  if (!order_id) return
  try {
    const { profile } = await storeView(req.scope, id)
    res.json({ order: await getStoreOrder(req.scope, profile, order_id) })
  } catch (e) {
    sendError(res, e)
  }
}
