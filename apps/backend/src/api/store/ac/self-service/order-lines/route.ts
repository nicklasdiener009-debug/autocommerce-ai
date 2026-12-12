import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { orderLinesBody } from "../../../../../lib/self-service"
import { begin, loadReturnable, parseBody, proven } from "../shared"

/**
 * POST /store/ac/self-service/order-lines (commerce-operations.md 15).
 * Same order proof as the other order routes. Answers the lines a return can
 * name: id, title, ordered quantity and the quantity still returnable.
 * Reads only; nothing is recorded.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(orderLinesBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  const { lines } = await loadReturnable(req, ctx.store, order.order_id)
  res.status(200).json({ lines })
}
