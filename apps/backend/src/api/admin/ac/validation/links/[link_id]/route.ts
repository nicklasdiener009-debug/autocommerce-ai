import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { readEligibility } from "../../../../../../lib/validation/run/run"
import { ROUTE_ID, notFound } from "../../../lifecycle/shared"
import { deps, sendError } from "../../shared"

/**
 * GET /admin/ac/validation/links/:link_id: latest run, whether it still holds
 * for the current data and why not, the content to attest with its hash,
 * current attestations and entered costs.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const link_id = req.params.link_id ?? ""
  if (!ROUTE_ID.test(link_id)) return notFound(res, "link")
  try {
    res.json(await readEligibility(deps(req), link_id))
  } catch (e) {
    sendError(res, e)
  }
}
