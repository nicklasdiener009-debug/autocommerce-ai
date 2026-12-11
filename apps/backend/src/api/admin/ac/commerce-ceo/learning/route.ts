import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ceo, learningQuery, parse, sendError } from "../shared"

/** GET /admin/ac/commerce-ceo/learning?store_id[&proposal_status&limit&offset]. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(learningQuery, req.query, res)
  if (!q) return
  try {
    const { store_id, limit, offset, ...filter } = q
    res.json(await ceo(req).listLearning(store_id, filter, { limit, offset }))
  } catch (e) {
    sendError(res, e)
  }
}
