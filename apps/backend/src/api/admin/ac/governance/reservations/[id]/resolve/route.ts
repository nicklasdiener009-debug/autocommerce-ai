import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  governance,
  notFound,
  parse,
  requireUser,
  resolveBody,
  requireStore,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/governance/reservations/:id/resolve {state: confirmed|released,
 * amount_minor?, store_id} (store_id required, or global): an admin user settles an uncertain or committed
 * reservation together with its store/global twin; another store's is 404.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "reservation")
  const b = parse(resolveBody, req.body, res)
  if (!b) return
  const scope = requireStore(b, res)
  if (!scope) return
  const { store_id: _scope, ...input } = b
  try {
    const reservations = await governance(req).resolveReservation(
      id,
      input,
      user,
      scope
    )
    res.json({ reservations })
  } catch (e) {
    sendError(res, e)
  }
}
