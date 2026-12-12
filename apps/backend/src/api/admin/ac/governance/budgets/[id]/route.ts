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

/** GET /admin/ac/governance/budgets/:id?store_id (required, or global): account, spend and limit versions. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "budget")
  const q = parse(scopeQuery, req.query, res)
  if (!q) return
  const scope = requireStore(q, res)
  if (!scope) return
  try {
    res.json({
      budget: await governance(req).getBudget(id, scope),
    })
  } catch (e) {
    sendError(res, e)
  }
}
