import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { pricingService } from "../../../../../../../workflows/pricing/store-prices"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  storeBody,
} from "../../../shared"

/**
 * POST /admin/ac/pricing/experiments/:id/start {store_id} (admin user):
 * always 403 `decision_required`. An experiment changes what customers pay,
 * so it can run only after an approved owner decision, and v1 has no running
 * state (commerce-operations.md 7.3).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    const experiment = await pricingService(req.scope).getExperiment(
      body.store_id,
      id
    )
    res.status(403).json({
      code: "decision_required",
      message: "a price experiment runs only after an approved owner decision",
      status: experiment.status,
    })
  } catch (e) {
    sendError(res, e)
  }
}
