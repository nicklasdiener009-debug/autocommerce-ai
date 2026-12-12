import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  governance,
  notFound,
  parse,
  scopeQuery,
  requireStore,
  sendError,
} from "../../shared"

/** GET /admin/ac/governance/approvals/:id?store_id (required, or global): another store's is 404. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const q = parse(scopeQuery, req.query, res)
  if (!q) return
  const scope = requireStore(q, res)
  if (!scope) return
  try {
    res.json({
      approval: await governance(req).getApproval(id, scope),
    })
  } catch (e) {
    sendError(res, e)
  }
}
