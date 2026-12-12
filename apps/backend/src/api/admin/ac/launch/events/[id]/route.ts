import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import {
  launchDeps,
  requireStoreScope,
  sendError,
  storeQuery,
} from "../../shared"

/** GET /admin/ac/launch/events/:id?store_id (required): another store's is 404. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const eid = req.params.id ?? ""
  if (!ROUTE_ID.test(eid)) return notFound(res, "event")
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  const store_id = requireStoreScope(q, res)
  if (!store_id) return
  try {
    const event = await launchDeps(req).stores.getPublicationEvent(eid)
    if (!event || event.store_id !== store_id) return notFound(res, "event")
    res.json({ event })
  } catch (e) {
    sendError(res, e)
  }
}
