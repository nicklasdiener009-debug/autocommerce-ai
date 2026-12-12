import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound } from "../../lifecycle/shared"
import { launchDeps, sendError } from "../../launch/shared"

/** GET /admin/ac/stores/:id */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  try {
    res.json({ store: await launchDeps(req).stores.getStore(sid) })
  } catch (e) {
    sendError(res, e)
  }
}
