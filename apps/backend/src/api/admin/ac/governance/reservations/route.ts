import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { governance, parse, reservationsQuery, sendError } from "../shared"

/** GET /admin/ac/governance/reservations[?account_id&state&store_id&limit&offset]. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(reservationsQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      reservations: await governance(req).listReservations(q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
