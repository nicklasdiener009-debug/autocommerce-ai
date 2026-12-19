import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { recordSelfConfirm, stepUp } from "../../../../self-confirm"
import {
  ROUTE_ID,
  confirmChangeBody,
  governance,
  notFound,
  parse,
  requireStore,
  requireUser,
  sendError,
} from "../../../shared"

/**
 * POST /admin/ac/governance/approvals/:id/confirm-change {store_id, phrase,
 * password} (B168-04b, lead DEC). Applies a pending governance change or
 * budget raise: only the admin who asked, 15 minutes or more after the
 * request, with the exact phrase and the password typed again. 201 with
 * {setting} or {budget} plus {change}; 401 step-up, 400
 * confirmation_phrase_mismatch, 409 cooling_off_active. Two SELF_CONFIRM
 * audit rows. API keys 403.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "approval")
  const b = parse(confirmChangeBody, req.body, res)
  if (!b) return
  const scope = requireStore(b, res)
  if (!scope) return
  try {
    const found = await governance(req).getApproval(id, scope)
    const subject = {
      user_id: user.id,
      kind: "critical_change" as const,
      subject_id: id,
      store_id: (found as { store_id?: string | null }).store_id ?? null,
    }
    if (!(await stepUp(req, res, subject, b.password))) return
    const { change, result } = await governance(req).confirmCriticalChange(
      id,
      { phrase: b.phrase },
      user,
      scope
    )
    await recordSelfConfirm(req, {
      kind: "critical_change",
      subject_id: id,
      actor_id: user.id,
      store_id: change.store_id,
      status: 201,
    })
    res
      .status(201)
      .json(
        change.kind === "budget_raise"
          ? { budget: result, change }
          : { setting: result, change }
      )
  } catch (e) {
    sendError(res, e)
  }
}
