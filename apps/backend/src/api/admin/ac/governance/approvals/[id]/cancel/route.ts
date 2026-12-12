import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  cancelBody,
  governance,
  notFound,
  parse,
  requireUser,
  requireStore,
  sendError,
} from "../../../shared"

/** POST /admin/ac/governance/approvals/:id/cancel {store_id} (required, or global): admin user only. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const b = parse(cancelBody, req.body, res)
  if (!b) return
  const scope = requireStore(b, res)
  if (!scope) return
  try {
    const approval = await governance(req).cancelApproval(id, user, scope)
    res.json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
