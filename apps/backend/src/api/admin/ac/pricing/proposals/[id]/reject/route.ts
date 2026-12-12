import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { pricingService } from "../../../../../../../workflows/pricing/store-prices"
import {
  parse,
  requireUser,
  routeId,
  sendError,
  storeBody,
} from "../../../shared"

/** POST /admin/ac/pricing/proposals/:id/reject {store_id} (admin user): `proposed` -> `rejected`. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(storeBody, req.body, res)
  if (!body) return
  try {
    res.json({
      proposal: await pricingService(req.scope).rejectProposal(
        body.store_id,
        id,
        actor.id
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
