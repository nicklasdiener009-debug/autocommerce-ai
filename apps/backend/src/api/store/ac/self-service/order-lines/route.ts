import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  NOT_FOUND,
  orderLinesBody,
  remainingUnits,
} from "../../../../../lib/self-service"
import { POST_PURCHASE_MODULE } from "../../../../../modules/post-purchase"
import type PostPurchaseModuleService from "../../../../../modules/post-purchase/service"
import { resolveOrderPayments } from "../../../../../workflows/post-purchase/sources"
import { begin, parseBody, proven } from "../shared"

/**
 * POST /store/ac/self-service/order-lines (commerce-operations.md 15).
 * Same order proof as the other order routes. Answers the lines a return can
 * name: id, ordered quantity and the quantity still returnable (AG-016-03,
 * ported onto the round-2 return rules). Reads only; nothing is recorded.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(orderLinesBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  // Line ids and quantities are order facts: only a proof with the order's
  // token may read them (IR-W2-83 H1). Same body as a failed proof.
  if (order.identity !== "order_token") {
    res.status(404).json(NOT_FOUND)
    return
  }
  const facts = await resolveOrderPayments(req.scope).read(order.order_id)
  const ordered = (facts?.lines ?? []).filter((l) => l.quantity > 0)
  const returns = await req.scope
    .resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
    .listReturns({ store_id: ctx.store, order_id: order.order_id, limit: 200 })
  const left = remainingUnits(ordered, returns)
  res.status(200).json({
    lines: ordered.map((l) => ({
      order_line_id: l.order_line_id,
      quantity: l.quantity,
      returnable_quantity: Math.max(0, left.get(l.order_line_id) ?? 0),
    })),
  })
}
