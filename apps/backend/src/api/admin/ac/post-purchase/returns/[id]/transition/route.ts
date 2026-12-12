import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { advanceReturn } from "../../../../../../../workflows/post-purchase/flows"
import {
  parseScoped,
  requireUser,
  returnTransitionBody,
  routeId,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/post-purchase/returns/:id/transition {store_id, to:
 * in_transit | received | closed | cancelled, reason_code,
 * supplier_return_ref?, evidence_ref?} (admin user).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = routeId(req, res, "id", "return")
  if (!id) return
  const body = await parseScoped(returnTransitionBody, req.body, req, res)
  if (!body) return
  try {
    res.json({
      return_request: await advanceReturn(req.scope, {
        ...body,
        return_request_id: id,
        actor: { type: "admin", id: user },
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
