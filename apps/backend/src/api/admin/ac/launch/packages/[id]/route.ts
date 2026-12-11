import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { getPackage } from "../../../../../../lib/launch/publish/package"
import { ROUTE_ID, notFound } from "../../../lifecycle/shared"
import { launchDeps, sendError } from "../../shared"

/** GET /admin/ac/launch/packages/:id */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const pid = req.params.id ?? ""
  if (!ROUTE_ID.test(pid)) return notFound(res, "package")
  try {
    res.json({ package: await getPackage(launchDeps(req), pid) })
  } catch (e) {
    sendError(res, e)
  }
}
