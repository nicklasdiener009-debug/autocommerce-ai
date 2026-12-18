import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import {
  RECEIVED,
  SELF_SERVICE_ACTOR_ID,
  cancelBody,
  cancelCaseText,
  requestCancel,
} from "../../../../../lib/self-service"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type { OrderOpsModuleService } from "../../../../../modules/order-ops"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import type SupportModuleService from "../../../../../modules/support/service"
import { begin, parseBody, proven } from "../shared"

/**
 * POST /store/ac/self-service/cancel-request (commerce-operations.md 15).
 * Never cancels the Medusa order and never refunds; an admin decides.
 * - Proven with reference and token: order_ops moves to
 *   `cancellation_requested`, which parks supplier submission.
 * - Proven by e-mail only: a support case for an admin, fulfilment is not
 *   paused (IR-W2-54 M1), answer 202 `received`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(cancelBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  const log = (outcome: string, extra: Record<string, string> = {}) =>
    ctx.logger.info(
      formatLog("self-service", "cancel.requested", {
        store_id: ctx.store,
        order_id: order.order_id,
        identity: order.identity,
        outcome,
        ...extra,
      })
    )

  if (order.identity === "order_email") {
    const kase = await req.scope
      .resolve<SupportModuleService>(SUPPORT_MODULE)
      .createCase(
        ctx.store,
        {
          language: body.language,
          channel: "other",
          body: cancelCaseText(order.order_id, body.reason),
        },
        { type: "system", id: SELF_SERVICE_ACTOR_ID }
      )
    log("support_case", { case_id: kase.id })
    res.status(202).json(RECEIVED)
    return
  }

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
  log(out.ok ? out.status : out.code)
  if (!out.ok) {
    res.status(409).json({
      code: out.code,
      message: "this order can no longer be cancelled; ask for a return",
    })
    return
  }
  res.status(202).json({ status: out.status })
}
