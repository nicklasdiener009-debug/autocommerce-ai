import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  ROUTE_ID,
  lifecycle,
  notFound,
  parse,
  sendError,
} from "../../../lifecycle/shared"
import {
  recordSelfConfirm,
  stepUp,
  stepUpPassword,
} from "../../../self-confirm"

type AuthedRequest = MedusaRequest & {
  auth_context?: { actor_id?: string; actor_type?: string }
}

const confirmBody = z.strictObject({
  phrase: z.string().min(1).max(64),
  password: stepUpPassword,
})

/**
 * POST /admin/ac/approvals/:id/confirm {phrase, password} (B183-08, lead
 * DEC). The admin who requested a launch or publication approval confirms
 * it here, never in one click on the decision route: requester only, 15
 * minutes or more after the request, the exact phrase `APPROVE <SUBJECT>`
 * and the password typed again (step-up). 401 step_up_required|failed, 403
 * not_own_request, 400 confirmation_phrase_mismatch, 409 cooling_off_active
 * or already decided. Two SELF_CONFIRM audit rows. API keys 403.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const auth = (req as AuthedRequest).auth_context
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
      message: "only a signed-in admin user can confirm an approval",
    })
    return
  }
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const body = parse(confirmBody, req.body, res)
  if (!body) return
  try {
    const found = await lifecycle(req).getApproval(id)
    if (!found) return notFound(res, "approval")
    const subject = {
      user_id: auth.actor_id,
      kind: "lifecycle_approval" as const,
      subject_id: id,
      store_id: found.store_id ?? null,
    }
    if (!(await stepUp(req, res, subject, body.password))) return
    const approval = await lifecycle(req).confirmOwnApproval(
      id,
      { phrase: body.phrase },
      auth,
      req.scope.resolve(Modules.USER)
    )
    await recordSelfConfirm(req, {
      ...subject,
      actor_id: auth.actor_id,
      status: 200,
    })
    res.json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
