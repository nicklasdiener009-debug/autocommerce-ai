import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { decideReturn } from "../../../../../../../workflows/post-purchase/flows"
import {
  parseScoped,
  requireUser,
  returnDecideBody,
  routeId,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/post-purchase/returns/:id/decide {store_id, decision:
 * authorise | reject | escalate, reason_code, approval_id?} (admin user).
 * Authorising goes through governance `return.authorise`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = routeId(req, res, "id", "return")
  if (!id) return
  const body = await parseScoped(returnDecideBody, req.body, req, res)
  if (!body) return
  try {
    res.json({
      return_request: await decideReturn(req.scope, {
        ...body,
        return_request_id: id,
        actor: { type: "admin", id: user },
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
