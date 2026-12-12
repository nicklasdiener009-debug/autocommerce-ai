import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { createReturn } from "../../../../../workflows/post-purchase/flows"
import {
  parseScoped,
  postPurchaseService,
  requireUser,
  returnCreateBody,
  returnListQuery,
  sendError,
} from "../shared"

/** GET /admin/ac/post-purchase/returns?store_id&order_id&status&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await parseScoped(returnListQuery, req.query, req, res)
  if (!q) return
  try {
    res.json({ returns: await postPurchaseService(req).listReturns(q) })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/post-purchase/returns {store_id, order_id, lines,
 * reason_code, idempotency_key} (admin user, on the customer's behalf). The
 * store's commercial policy is evaluated and stored; the return goes to
 * review. Legal rights are not decided by code.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = await parseScoped(returnCreateBody, req.body, req, res)
  if (!body) return
  try {
    const r = await createReturn(req.scope, {
      ...body,
      actor: { type: "admin", id: user },
    })
    res.status(r.created ? 201 : 200).json({ return_request: r.return_request })
  } catch (e) {
    sendError(res, e)
  }
}
