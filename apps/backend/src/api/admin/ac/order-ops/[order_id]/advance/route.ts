import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../../../../lib/log"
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

/**
 * POST /admin/ac/order-ops/:order_id/advance {store_id} — an admin asks the
 * orchestration to look at the order now (same steps and governance as the
 * sweep; its steps are recorded as the system actor, and the admin who pressed
 * Advance is written to the log, IR-W2-96 L1). 200 with the resulting status; 409 `busy` while another worker
 * holds the order.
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
    await deps.store.get(order_id, body.store_id)
    req.scope.resolve(ContainerRegistrationKeys.LOGGER).info(
      formatLog("order-ops", "advanced_by_admin", {
        store_id: body.store_id,
        order_id,
        actor_id: actor.id,
      })
    )
    const r = await advanceOrder(deps, { order_id })
    if (r.status === "busy") {
      res
        .status(409)
        .json({ code: "busy", message: "another worker holds this order" })
      return
    }
    res.json({
      order_ops: await deps.store.get(order_id, body.store_id),
      reason: r.reason,
    })
  } catch (e) {
    sendError(res, e)
  }
}
