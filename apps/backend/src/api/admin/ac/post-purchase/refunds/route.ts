import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { createRefund } from "../../../../../workflows/post-purchase/flows"
import {
  parseScoped,
  postPurchaseService,
  refundCreateBody,
  refundListQuery,
  requireUser,
  sendError,
} from "../shared"

/** GET /admin/ac/post-purchase/refunds?store_id&order_id&status&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await parseScoped(refundListQuery, req.query, req, res)
  if (!q) return
  try {
    res.json({ refunds: await postPurchaseService(req).listRefunds(q) })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/post-purchase/refunds {store_id, order_id, amount_minor,
 * currency, reason_code, return_request_id?, idempotency_key} (admin user).
 * 201 new, 200 repeat; 409 `refund_exceeds_captured` when the amount does
 * not fit captured minus refunded minus committed requests.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = await parseScoped(refundCreateBody, req.body, req, res)
  if (!body) return
  try {
    const r = await createRefund(req.scope, {
      ...body,
      actor: { type: "admin", id: user },
    })
    res.status(r.created ? 201 : 200).json({ refund: r.refund })
  } catch (e) {
    sendError(res, e)
  }
}
