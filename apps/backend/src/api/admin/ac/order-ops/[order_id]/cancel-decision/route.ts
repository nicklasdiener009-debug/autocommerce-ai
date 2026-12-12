import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { orderOpsDeps } from "../../../../../../workflows/order-ops/deps"
import { advanceOrder } from "../../../../../../workflows/order-ops/flows"
import {
  cancelDecisionBody,
  parse,
  requireStore,
  requireUser,
  routeId,
  sendError,
} from "../../shared"

/**
 * POST /admin/ac/order-ops/:order_id/cancel-decision {store_id, decision:
 * approve | decline, reason_code} (admin user). Decides a customer's
 * self-service cancellation request (order_ops `cancellation_requested`):
 * - decline: back to the state recorded when the request came in, then the
 *   orchestration continues (supplier submission resumes).
 * - approve: order_ops `cancelled` (admin-only transition, audited with the
 *   admin and reason). It never cancels the Medusa order and never refunds;
 *   a refund still goes through the governed refund routes.
 * 409 `invalid_state` unless the order is `cancellation_requested`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const body = parse(cancelDecisionBody, req.body, res)
  if (!body) return
  if (!(await requireStore(req, res, body.store_id))) return
  try {
    const deps = orderOpsDeps(req.scope)
    const row = await deps.store.get(order_id, body.store_id)
    const target =
      body.decision === "approve" ? "cancelled" : row.recorded_status
    if (row.status !== "cancellation_requested" || !target) {
      res.status(409).json({
        code: "invalid_state",
        message: "only a cancellation request can be decided here",
      })
      return
    }
    await deps.store.transition({
      order_id,
      store_id: body.store_id,
      expected_from: row.status,
      path: [target],
      actor,
      reason_code: `cancel_${body.decision}:${body.reason_code}`.slice(0, 120),
    })
    const r =
      body.decision === "decline"
        ? await advanceOrder(deps, { order_id, actor })
        : undefined
    res.json({
      order_ops: await deps.store.get(order_id, body.store_id),
      reason: r?.reason,
    })
  } catch (e) {
    sendError(res, e)
  }
}
