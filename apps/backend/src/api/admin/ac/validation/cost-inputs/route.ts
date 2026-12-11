import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { addCostInput } from "../../../../../lib/validation/run/run"
import { parse } from "../../lifecycle/shared"
import { deps, paymentFeeBody, requireUser, sendError } from "../shared"

/** POST /admin/ac/validation/cost-inputs: a payment fee of one market, for every link. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = parse(paymentFeeBody, req.body, res)
  if (!body) return
  try {
    const cost_input = await addCostInput(
      deps(req),
      { ...body, link_id: null },
      user
    )
    res.status(201).json({ cost_input })
  } catch (e) {
    sendError(res, e)
  }
}
