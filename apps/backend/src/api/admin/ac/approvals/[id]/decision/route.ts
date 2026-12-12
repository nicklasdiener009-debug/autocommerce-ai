import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import {
  ROUTE_ID,
  decisionBody,
  lifecycle,
  notFound,
  parse,
  sendError,
} from "../../../lifecycle/shared"

type AuthedRequest = MedusaRequest & {
  auth_context?: { actor_id?: string; actor_type?: string }
}

/**
 * POST /admin/ac/approvals/:id/decision { decision: approved | rejected, note? }.
 * Only a signed-in admin user decides (section 4): a secret API key is a
 * valid admin credential for reads but gets 403 `approval_forbidden` here.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const auth = (req as AuthedRequest).auth_context
  // A token that outlived its user is refused before anything else
  // (AG-015-08); decideApproval checks the user again in its transaction.
  if (
    auth?.actor_type !== "user" ||
    typeof auth.actor_id !== "string" ||
    !ROUTE_ID.test(auth.actor_id) ||
    !(
      await req.scope
        .resolve(Modules.USER)
        .listUsers({ id: auth.actor_id }, { take: 1 })
    )[0]
  ) {
    res.status(403).json({
      code: "approval_forbidden",
      message: "only a signed-in admin user can decide an approval",
    })
    return
  }
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const body = parse(decisionBody, req.body, res)
  if (!body) return
  try {
    const users = req.scope.resolve(Modules.USER)
    const approval = await lifecycle(req).decideApproval(id, body, auth, users)
    res.json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
