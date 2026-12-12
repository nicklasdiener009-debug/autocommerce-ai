import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../../../workflows/pricing/store-prices"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  storeBody,
} from "../../../shared"

/**
 * POST /admin/ac/pricing/alerts/:id/acknowledge {store_id} (admin user):
 * records who saw the alert. Append only and idempotent: 201 for the first
 * acknowledgement, 200 with the first record for a repeat; 404 for another
 * store's alert. It does not close the alert or touch any price.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    await resolveStorePrices(req.scope).store(body.store_id)
    const r = await pricingService(req.scope).acknowledgeAlert(
      body.store_id,
      id,
      actor.id
    )
    res.status(r.created ? 201 : 200).json({
      alert_id: r.ack.alert_id,
      acknowledged_by: r.ack.acknowledged_by,
      acknowledged_at: r.ack.acknowledged_at,
      created: r.created,
    })
  } catch (e) {
    sendError(res, e)
  }
}
