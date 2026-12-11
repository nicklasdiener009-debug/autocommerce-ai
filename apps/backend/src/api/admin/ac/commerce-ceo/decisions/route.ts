import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ceo, decisionsQuery, parse, sendError, scoped } from "../shared"

/** GET /admin/ac/commerce-ceo/decisions?store_id[&agent_id&cycle_id&execution_status&limit&offset]. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, decisionsQuery)
  if (!q) return
  try {
    const { store_id, limit, offset, ...filter } = q
    res.json(await ceo(req).listDecisions(store_id, filter, { limit, offset }))
  } catch (e) {
    sendError(res, e)
  }
}
