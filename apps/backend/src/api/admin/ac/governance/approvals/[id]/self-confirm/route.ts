import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { recordSelfConfirm, stepUp } from "../../../../self-confirm"
import {
  ROUTE_ID,
  governance,
  notFound,
  parse,
  requireStore,
  requireUser,
  selfConfirmBody,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/governance/approvals/:id/self-confirm {store_id, password}
 * (B168-04b, lead DEC). The admin who requested the approval approves it
 * after the cooling-off period, with the password typed again (step-up).
 * 401 step_up_required|step_up_failed, 403 not_own_request, 409
 * cooling_off_active. Writes two SELF_CONFIRM audit rows. API keys 403.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const b = parse(selfConfirmBody, req.body, res)
  if (!b) return
  const scope = requireStore(b, res)
  if (!scope) return
  try {
    // Another store's record is 404 before any password check.
    const found = await governance(req).getApproval(id, scope)
    const subject = {
      user_id: user.id,
      kind: "approval" as const,
      subject_id: id,
      store_id: (found as { store_id?: string | null }).store_id ?? null,
    }
    if (!(await stepUp(req, res, subject, b.password))) return
    const approval = await governance(req).selfConfirmApproval(id, user, scope)
    await recordSelfConfirm(req, {
      kind: "approval",
      subject_id: id,
      actor_id: user.id,
      store_id: approval.store_id,
      status: 200,
    })
    res.json({ approval })
  } catch (e) {
    sendError(res, e)
  }
}
