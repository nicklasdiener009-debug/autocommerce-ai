import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { orderOpsDeps } from "../../../../../../../workflows/order-ops/deps"
import { sendNotice } from "../../../../../../../workflows/order-ops/notices"
import {
  requireStore,
  parse,
  requireUser,
  routeId,
  sendBody,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/order-ops/notices/:id/send {store_id, approval_id?} — an
 * admin puts a denied, awaiting-approval or failed notice back to pending
 * and makes one attempt (governance `customer_message.send` still decides;
 * pass the granted approval). A sent or uncertain notice is never re-sent
 * (409).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(sendBody, req.body, res)
  if (!body) return
  if (!(await requireStore(req, res, body.store_id))) return
  try {
    const deps = orderOpsDeps(req.scope)
    await deps.store.requeueNotice({
      notice_id: id,
      store_id: body.store_id,
      actor,
    })
    const result = await sendNotice(deps, id, {
      approval_id: body.approval_id,
    })
    res.json({
      result,
      notice: await deps.store.getNotice(id, body.store_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
