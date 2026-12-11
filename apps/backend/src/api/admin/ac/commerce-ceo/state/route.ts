import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { readBusinessState } from "../../../../../workflows/commerce-ceo/sources"
import { parse, storeQuery, scoped } from "../shared"

/**
 * GET /admin/ac/commerce-ceo/state?store_id: the business state read model
 * (6.8) as read now, with a freshness time and label per source; an
 * unavailable source says why and shows no numbers.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  res.json({ state: await readBusinessState(req.scope, q.store_id) })
}
