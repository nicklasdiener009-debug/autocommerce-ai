import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { createSupplierOrdersForOrder } from "../../../../workflows/supplier-orders/flows"
import { supplierOrders } from "../../../../workflows/supplier-orders/steps"
import { createBody, listQuery, parse, requireUser, sendError } from "./shared"

/** GET /admin/ac/supplier-orders?store_id&order_id&supplier_id&status&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(listQuery, req.query, res)
  if (!q) return
  try {
    const { store_id, limit, offset, ...filter } = q
    const r = await supplierOrders(req.scope).listScoped(
      { store_id, ...filter },
      { limit, offset }
    )
    res.json({ ...r, limit, offset })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/supplier-orders {store_id, order_id}: routes a paid order
 * and creates draft supplier orders (admin user). 201 with the supplier
 * orders (200 when they already existed), 409 `routing_blocked` with the
 * per-line reasons, 409 `payment_not_verified`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(createBody, req.body, res)
  if (!body) return
  try {
    const r = await createSupplierOrdersForOrder(req.scope, { ...body, actor })
    if (r.status === "blocked") {
      res.status(409).json({
        code: "routing_blocked",
        message: "no eligible supplier for every line",
        reasons: r.reasons,
      })
      return
    }
    res.status(r.created.length > 0 ? 201 : 200).json(r)
  } catch (e) {
    sendError(res, e)
  }
}
