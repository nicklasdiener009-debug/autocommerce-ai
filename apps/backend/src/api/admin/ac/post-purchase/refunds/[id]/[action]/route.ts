import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  cancelRefund,
  executeRefund,
  reconcileRefund,
  retryRefund,
} from "../../../../../../../workflows/post-purchase/flows"
import {
  REFUND_ACTIONS,
  parseScoped,
  refundActionBody,
  requireUser,
  routeId,
  sendError,
  type RefundAction,
} from "../../../shared"

/**
 * POST /admin/ac/post-purchase/refunds/:id/(execute|reconcile|cancel|retry)
 * {store_id, approval_id?, reason_code?} — admin user only.
 * - execute: one governed submission attempt to Stripe TEST (403
 *   `approval_required` / `governance_denied`, 409 for state refusals).
 * - reconcile: look the attempt up at Stripe; never re-sends.
 * - cancel: requested, awaiting_approval or failed -> cancelled.
 * - retry: resubmit a failed refund through governance (new attempt, new
 *   keys); it stays failed when governance does not allow.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = routeId(req, res, "id", "refund")
  if (!id) return
  const action = req.params?.action as RefundAction
  if (!(REFUND_ACTIONS as readonly string[]).includes(action)) {
    res.status(404).json({ code: "not_found", message: "action not found" })
    return
  }
  const body = await parseScoped(refundActionBody, req.body, req, res)
  if (!body) return
  const actor = { type: "admin" as const, id: user }
  const base = { refund_request_id: id, store_id: body.store_id, actor }
  try {
    switch (action) {
      case "execute":
        res.json(
          await executeRefund(req.scope, {
            ...base,
            approval_id: body.approval_id,
          })
        )
        return
      case "reconcile":
        res.json(await reconcileRefund(req.scope, base))
        return
      case "cancel":
        res.json({
          refund: await cancelRefund(req.scope, {
            ...base,
            reason_code: body.reason_code ?? "admin_cancelled",
          }),
        })
        return
      case "retry":
        res.json(
          await retryRefund(req.scope, {
            ...base,
            approval_id: body.approval_id,
          })
        )
        return
    }
  } catch (e) {
    sendError(res, e)
  }
}
