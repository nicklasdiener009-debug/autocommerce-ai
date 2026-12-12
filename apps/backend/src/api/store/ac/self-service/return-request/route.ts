import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import { returnBody, returnKey } from "../../../../../lib/self-service"
import { createReturn } from "../../../../../workflows/post-purchase/flows"
import { resolveOrderPayments } from "../../../../../workflows/post-purchase/sources"
import { SELF_SERVICE_ACTOR_ID } from "../../../../../lib/self-service"
import { NOT_FOUND } from "../../../../../lib/self-service"
import { begin, parseBody, proven, sendKnown } from "../shared"

const RETURN_ERRORS = ["line_not_in_order", "quantity_exceeds_order"] as const

/**
 * POST /store/ac/self-service/return-request (commerce-operations.md 15).
 * Creates a post-purchase return request under the store's policy; it goes
 * to review and an admin decides. Without `lines` the whole order returns.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(returnBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  let lines = body.lines
  if (!lines) {
    const facts = await resolveOrderPayments(req.scope).read(order.order_id)
    lines = (facts?.lines ?? []).filter((l) => l.quantity > 0)
    if (!lines.length) {
      res.status(404).json(NOT_FOUND)
      return
    }
  }
  try {
    const r = await createReturn(req.scope, {
      store_id: ctx.store,
      order_id: order.order_id,
      lines,
      reason_code: body.reason_code,
      idempotency_key: returnKey(order.order_id, body.lines, body.reason_code),
      actor: {
        type: "system",
        id: `${SELF_SERVICE_ACTOR_ID}:${order.identity}`,
      },
    })
    ctx.logger.info(
      formatLog("self-service", "return.requested", {
        store_id: ctx.store,
        order_id: order.order_id,
        return_request_id: r.return_request.id,
        identity: order.identity,
        created: r.created,
      })
    )
    res.status(202).json({
      status: r.return_request.status,
      return_request_id: r.return_request.id,
    })
  } catch (e) {
    sendKnown(res, e, RETURN_ERRORS)
  }
}
