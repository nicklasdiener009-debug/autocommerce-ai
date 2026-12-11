import { resolveStorePrices } from "../../../../../../workflows/pricing/store-prices"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { runPricingAlerts } from "../../../../../../workflows/pricing/alerts"
import { parse, requireUser, sendError, storeBody } from "../../shared"

/** POST /admin/ac/pricing/alerts/run {store_id} (admin user): the alerts check for one store now. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    await resolveStorePrices(req.scope).store(body.store_id)
    res.json(await runPricingAlerts(req.scope, { store_id: body.store_id }))
  } catch (e) {
    sendError(res, e)
  }
}
