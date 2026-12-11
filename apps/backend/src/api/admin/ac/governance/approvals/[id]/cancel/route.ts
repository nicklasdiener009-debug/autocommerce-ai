import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  cancelBody,
  governance,
  notFound,
  parse,
  requireUser,
  sendError,
} from "../../../shared"

/** POST /admin/ac/governance/approvals/:id/cancel {store_id?}: admin user only. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const b = parse(cancelBody, req.body, res)
  if (!b) return
  try {
    const approval = await governance(req).cancelApproval(
      id,
      user,
      "store_id" in b ? { store_id: b.store_id } : {}
    )
    res.json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
