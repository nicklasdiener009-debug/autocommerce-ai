import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  NOT_FOUND,
  orderLinesBody,
  returnableLines,
} from "../../../../../lib/self-service"
import { begin, parseBody, proven, readReturnState } from "../shared"

/**
 * POST /store/ac/self-service/order-lines {order} (commerce-operations.md
 * 15, AG-016-02). Answers the lines a return can name: id, title, variant
 * title, ordered quantity and the quantity still returnable. Order facts
 * need the order's reference and token (`order_token`): an e-mail-only
 * proof answers the same 404 as an unknown order, because display ids are
 * sequential and `order_email` never grants order facts (IR-W2-70 High).
 * Reads only; nothing is recorded. The return request re-checks the open
 * quantity under the order's lock, so this answer is advisory.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(orderLinesBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  if (order.identity !== "order_token") {
    res.status(404).json(NOT_FOUND)
    return
  }
  const { items, returns } = await readReturnState(
    req.scope,
    ctx.store,
    order.order_id
  )
  res.status(200).json({ lines: returnableLines(items, returns) })
}
