import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { storeSetup } from "../../../../../../modules/store-launch/setup"
import { ROUTE_ID, notFound } from "../../../lifecycle/shared"
import { sendError } from "../../../launch/shared"

/**
 * GET /admin/ac/stores/:id/setup-check: the section 7.2 rules the store
 * breaks now (key, channel, list type and rule, stock link); empty is ok.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  try {
    const problems = await storeSetup(req.scope).inspectStore(sid)
    res.json({ store_id: sid, ok: problems.length === 0, problems })
  } catch (e) {
    sendError(res, e)
  }
}
