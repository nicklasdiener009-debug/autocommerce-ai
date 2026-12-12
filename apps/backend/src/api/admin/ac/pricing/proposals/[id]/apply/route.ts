import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { applyProposal } from "../../../../../../../workflows/pricing/apply"
import {
  applyBody,
  parse,
  requireUser,
  routeId,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/pricing/proposals/:id/apply {store_id, approval_id?} (admin
 * user): governance `price.apply`, then the write through the store_launch
 * service. 200 with the proposal and history entry; 403 `governance_denied`
 * or `approval_required`; 409 `price_changed` when the store price is no
 * longer the expected one; 409 `proposal_not_open`; 423 `price_busy`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = routeId(req, res, "id")
  if (!id) return
  const body = parse(applyBody, req.body, res)
  if (!body) return
  try {
    res.json(
      await applyProposal(req.scope, {
        store_id: body.store_id,
        proposal_id: id,
        approval_id: body.approval_id,
        actor,
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
