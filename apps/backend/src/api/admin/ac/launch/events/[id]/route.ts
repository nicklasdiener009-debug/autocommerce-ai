import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, notFound } from "../../../lifecycle/shared"
import { launchDeps, sendError } from "../../shared"

/** GET /admin/ac/launch/events/:id */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const eid = req.params.id ?? ""
  if (!ROUTE_ID.test(eid)) return notFound(res, "event")
  try {
    const event = await launchDeps(req).stores.getPublicationEvent(eid)
    if (!event) return notFound(res, "event")
    res.json({ event })
  } catch (e) {
    sendError(res, e)
  }
}
