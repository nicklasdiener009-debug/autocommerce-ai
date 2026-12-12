import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import { cancelBody, requestCancel } from "../../../../../lib/self-service"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type { OrderOpsModuleService } from "../../../../../modules/order-ops"
import { begin, parseBody, proven } from "../shared"

/**
 * POST /store/ac/self-service/cancel-request (commerce-operations.md 15).
 * Records the customer's wish: order_ops moves to `cancellation_requested`
 * and an admin decides. Never cancels the Medusa order, never refunds.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(cancelBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  const ops = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const out = await requestCancel(
    {
      get: (id, store) => ops.get(id, store),
      ensure: (i) => ops.ensure(i),
      transition: (i) => ops.transition(i as any),
    },
    {
      order_id: order.order_id,
      store_id: ctx.store,
      identity: order.identity,
      reason: body.reason,
    }
  )
  ctx.logger.info(
    formatLog("self-service", "cancel.requested", {
      store_id: ctx.store,
      order_id: order.order_id,
      identity: order.identity,
      outcome: out.ok ? out.status : out.code,
    })
  )
  if (!out.ok) {
    res.status(409).json({
      code: out.code,
      message: "this order can no longer be cancelled; ask for a return",
    })
    return
  }
  res.status(202).json({ status: out.status })
}
