import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { getPackage } from "../../../../../../lib/launch/publish/package"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import {
  launchDeps,
  requireStoreScope,
  sendError,
  storeQuery,
} from "../../shared"

/** GET /admin/ac/launch/packages/:id?store_id (required): another store's is 404. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const pid = req.params.id ?? ""
  if (!ROUTE_ID.test(pid)) return notFound(res, "package")
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  const store_id = requireStoreScope(q, res)
  if (!store_id) return
  try {
    const pkg = await getPackage(launchDeps(req), pid, store_id)
    res.json({ package: pkg })
  } catch (e) {
    sendError(res, e)
  }
}
