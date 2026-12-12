import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ceo,
  parse,
  proposalBody,
  requireUser,
  sendError,
  storeQuery,
  scoped,
} from "../../../shared"

/**
 * POST /admin/ac/commerce-ceo/learning/:id/decide?store_id {decision,
 * decision_ref?}: an admin user accepts (with the owner's D-number) or
 * rejects a proposed rule change. Recorded only; nothing is applied.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Actor first (AG-015-27): an API key or a deleted user gets 403 before the query or body is read.
  const user = await requireUser(req, res)
  if (!user) return
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  const b = parse(proposalBody, req.body, res)
  if (!b) return
  try {
    res.json({
      learning: await ceo(req).decideProposal(
        req.params.id,
        q.store_id,
        b,
        user
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
