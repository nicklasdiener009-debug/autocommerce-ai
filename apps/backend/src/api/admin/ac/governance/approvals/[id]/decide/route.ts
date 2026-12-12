import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  decideBody,
  governance,
  notFound,
  parse,
  requireUser,
  requireStore,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/governance/approvals/:id/decide
 * {decision: approved|rejected|revision_requested, reason_code, store_id} (store_id required, or global).
 * Admin user only (API keys 403); 409 when no longer pending or expired.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const b = parse(decideBody, req.body, res)
  if (!b) return
  const scope = requireStore(b, res)
  if (!scope) return
  const { store_id: _scope, ...decision } = b
  try {
    const approval = await governance(req).decideActionApproval(
      id,
      decision,
      user,
      scope
    )
    res.json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
