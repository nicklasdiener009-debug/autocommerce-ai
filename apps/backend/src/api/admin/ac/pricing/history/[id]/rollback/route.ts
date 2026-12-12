import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { proposeRollback } from "../../../../../../../workflows/pricing/propose"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  storeBody,
} from "../../../shared"

/**
 * POST /admin/ac/pricing/history/:id/rollback {store_id} (admin user): a new
 * proposal back to the entry's old price (apply it like any other). 201, or
 * 200 for a repeat while the price is unchanged; 409 `nothing_to_roll_back`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    const r = await proposeRollback(
      req.scope,
      { store_id: body.store_id, history_id: id },
      actor
    )
    res.status(r.created ? 201 : 200).json(r)
  } catch (e) {
    sendError(res, e)
  }
}
