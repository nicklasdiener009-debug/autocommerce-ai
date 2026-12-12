import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import {
  checkReturnLines,
  returnBody,
  returnKey,
} from "../../../../../lib/self-service"
import { createReturn } from "../../../../../workflows/post-purchase/flows"
import { SELF_SERVICE_ACTOR_ID } from "../../../../../lib/self-service"
import { NOT_FOUND } from "../../../../../lib/self-service"
import { begin, loadReturnable, parseBody, proven, sendKnown } from "../shared"

const RETURN_ERRORS = [
  "line_not_in_order",
  "quantity_exceeds_order",
  "nothing_returnable",
] as const

/**
 * POST /store/ac/self-service/return-request (commerce-operations.md 15).
 * Creates a post-purchase return request under the store's policy; it goes
 * to review and an admin decides. Without `lines` the whole returnable remainder returns; `lines` must come from
 * the order-lines route and fit the returnable quantity.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(returnBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  const key = returnKey(order.order_id, body.lines, body.reason_code)
  const { lines: available, returns } = await loadReturnable(
    req,
    ctx.store,
    order.order_id
  )
  // A repeat of an accepted request answers the same request: its own
  // quantity is held already, so it is not checked against the rest again.
  const repeat = returns.find(
    (r) => r.idempotency_key === `${ctx.store}:${key}`
  )
  let lines = body.lines
  if (repeat) {
    lines = repeat.lines
  } else if (!lines) {
    if (!available.length) {
      res.status(404).json(NOT_FOUND)
      return
    }
    lines = available
      .filter((l) => l.returnable_quantity > 0)
      .map((l) => ({
        order_line_id: l.order_line_id,
        quantity: l.returnable_quantity,
      }))
    if (!lines.length) {
      res.status(409).json({
        code: "nothing_returnable",
        message: "every line is already part of a return request",
      })
      return
    }
  } else {
    const refused = checkReturnLines(available, lines)
    if (refused) {
      res.status(409).json({
        code: refused,
        message:
          refused === "line_not_in_order"
            ? "a returned line is not part of the order"
            : "a returned quantity is more than can still be returned",
      })
      return
    }
  }
  try {
    const r = await createReturn(req.scope, {
      store_id: ctx.store,
      order_id: order.order_id,
      lines,
      reason_code: body.reason_code,
      idempotency_key: key,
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
