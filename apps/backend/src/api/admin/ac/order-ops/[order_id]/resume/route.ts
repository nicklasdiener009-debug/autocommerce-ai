import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { orderOpsDeps } from "../../../../../../workflows/order-ops/deps"
import { advanceOrder } from "../../../../../../workflows/order-ops/flows"
import {
  requireStore,
  parse,
  requireUser,
  routeId,
  sendError,
  storeBody,
} from "../../shared"

const RESUMABLE = new Set(["blocked_by_policy", "manual_intervention"])

/**
 * POST /admin/ac/order-ops/:order_id/resume {store_id} — an admin returns a
 * blocked_by_policy or manual_intervention order to the state recorded
 * when it stopped (contract 4.1; that transition is recorded as the admin),
 * then the orchestration continues as the system actor. The
 * cause (a blocked supplier order, a missing offer) must be fixed first,
 * or the order stops again. 409 `invalid_state` otherwise.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  if (!(await requireStore(req, res, body.store_id))) return
  try {
    const deps = orderOpsDeps(req.scope)
    const row = await deps.store.get(order_id, body.store_id)
    if (!RESUMABLE.has(row.status) || !row.recorded_status) {
      res.status(409).json({
        code: "invalid_state",
        message: "only a blocked or manual-intervention order can be resumed",
      })
      return
    }
    await deps.store.transition({
      order_id,
      store_id: body.store_id,
      expected_from: row.status,
      path: [row.recorded_status],
      actor,
      reason_code: "resumed_by_admin",
    })
    const r = await advanceOrder(deps, { order_id })
    res.json({
      order_ops: await deps.store.get(order_id, body.store_id),
      reason: r.reason,
    })
  } catch (e) {
    sendError(res, e)
  }
}
