import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  ROUTE_ID,
  deps,
  notFound,
  parseBody,
  requireUser,
  sendError,
} from "../../shared"

const ackBody = z.strictObject({ decision: z.literal("acknowledge") })

/**
 * POST /admin/ac/suppliers/stock-holds/:id { decision: "acknowledge" }
 * (B130-08). A signed-in admin confirms that a feed zeroing most of the
 * supplier's stock is real; the next sync with the same zeroing set then
 * applies it. Nothing is written to stock here.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!ROUTE_ID.test(req.params.id ?? "")) return notFound(res, "hold")
  // Awaited: on the 2c line requireUser looks the user up (B153-01).
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parseBody(ackBody, req, res)
  if (!body) return
  try {
    const hold = await deps(req).ports.offers.acknowledgeStockHold(
      req.params.id,
      actor
    )
    if (!hold) return notFound(res, "hold")
    res.json({ hold })
  } catch (e) {
    sendError(res, e)
  }
}
