import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, lifecycle, notFound, sendError } from "../shared"

/** GET /admin/ac/lifecycle/:link_id: the record's events (oldest first) and current state. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const link_id = req.params.link_id ?? ""
  if (!ROUTE_ID.test(link_id)) return notFound(res, "lifecycle record")
  try {
    const events = await lifecycle(req).listEvents(link_id)
    if (!events.length) return notFound(res, "lifecycle record")
    res.json({
      link_id,
      current_state: events[events.length - 1].to,
      events,
    })
  } catch (e) {
    sendError(res, e)
  }
}
