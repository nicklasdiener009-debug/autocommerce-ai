import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { verifyCaseIdentity } from "../../../../../../../lib/support/pipeline"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  actorOf,
  identityBody,
  identityDeps,
  pathId,
  sendError,
  storeScope,
  support,
} from "../../../shared"

/**
 * POST /admin/ac/support/cases/:id/identity {order_ref, token}: verifies the
 * customer's guest order reference and token through order_access (5.2).
 * The answer says only whether it verified, never why not; the token is
 * neither stored nor echoed. The third failure escalates the case.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  const body = parse(identityBody, req.body, res)
  if (!body) return
  try {
    const c = await verifyCaseIdentity(
      support(req),
      identityDeps(req),
      store,
      id,
      body,
      actorOf(req)
    )
    res.json({
      verified:
        c.identity_state === "verified_order_token" && c.order_id !== null,
      case: c,
    })
  } catch (e) {
    sendError(res, e)
  }
}
