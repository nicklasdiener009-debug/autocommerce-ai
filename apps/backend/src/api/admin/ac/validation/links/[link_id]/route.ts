import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { readEligibility } from "../../../../../../lib/validation/run/run"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { deps, eligibilityQuery, sendError } from "../../shared"

/**
 * GET /admin/ac/validation/links/:link_id[?store_id]: the store's latest run,
 * whether it still holds for the current data and why not, the content to
 * attest with its hash, current attestations and entered costs. Without
 * `store_id` nothing is eligible (`store_required`, section 7.2).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const link_id = req.params.link_id ?? ""
  if (!ROUTE_ID.test(link_id)) return notFound(res, "link")
  const query = parse(eligibilityQuery, req.query, res)
  if (!query) return
  try {
    res.json(await readEligibility(deps(req), link_id, query.store_id ?? null))
  } catch (e) {
    sendError(res, e)
  }
}
