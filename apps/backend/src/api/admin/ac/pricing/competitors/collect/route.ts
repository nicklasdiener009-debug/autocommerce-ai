import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { collectCompetitorPrices } from "../../../../../../workflows/pricing/competitors"
import { resolveStorePrices } from "../../../../../../workflows/pricing/store-prices"
import { collectBody, parse, requireUser, sendError } from "../../shared"

/**
 * POST /admin/ac/pricing/competitors/collect {store_id, variant_ids} (admin
 * user): asks the authorised source, if one is bound; otherwise answers
 * `status: "unavailable"` and records nothing.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(collectBody, req.body, res)
  if (!body) return
  try {
    await resolveStorePrices(req.scope).store(body.store_id)
    res.json(await collectCompetitorPrices(req.scope, body))
  } catch (e) {
    sendError(res, e)
  }
}
