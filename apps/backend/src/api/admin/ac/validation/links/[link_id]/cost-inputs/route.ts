import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { addCostInput } from "../../../../../../../lib/validation/run/run"
import { ROUTE_ID, notFound, parse } from "../../../../lifecycle/shared"
import { deps, requireUser, sendError, shippingCostBody } from "../../../shared"

/** POST /admin/ac/validation/links/:link_id/cost-inputs: shipping cost of one link and market. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const link_id = req.params.link_id ?? ""
  if (!ROUTE_ID.test(link_id)) return notFound(res, "link")
  const body = parse(shippingCostBody, req.body, res)
  if (!body) return
  try {
    const cost_input = await addCostInput(deps(req), { ...body, link_id }, user)
    res.status(201).json({ cost_input })
  } catch (e) {
    sendError(res, e)
  }
}
