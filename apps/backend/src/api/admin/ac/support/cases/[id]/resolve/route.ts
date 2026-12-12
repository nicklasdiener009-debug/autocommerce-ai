import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  emptyBody,
  pathId,
  requireUser,
  sendError,
  storeScope,
  support,
} from "../../../shared"

/** POST /admin/ac/support/cases/:id/resolve: admin decision, audited, idempotent; 409 invalid_transition. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Actor first (AG-015-27): an API key or a deleted user gets 403 before scope or body.
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  if (!parse(emptyBody, req.body, res)) return
  try {
    res.json({
      case: await support(req).resolveCase(store, id, {
        type: "admin",
        id: user,
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
