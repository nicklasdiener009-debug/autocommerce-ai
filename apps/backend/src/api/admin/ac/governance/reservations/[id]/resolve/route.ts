import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  governance,
  notFound,
  parse,
  requireUser,
  resolveBody,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/governance/reservations/:id/resolve {state: confirmed|released,
 * amount_minor?}: an admin user settles an uncertain or committed reservation.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "reservation")
  const b = parse(resolveBody, req.body, res)
  if (!b) return
  try {
    res.json({
      reservation: await governance(req).resolveReservation(id, b, user),
    })
  } catch (e) {
    sendError(res, e)
  }
}
