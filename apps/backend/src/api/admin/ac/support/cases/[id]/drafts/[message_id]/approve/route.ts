import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { notFound, parse } from "../../../../../../lifecycle/shared"
import {
  recordSelfConfirm,
  stepUp,
  stepUpPassword,
} from "../../../../../../self-confirm"
import {
  pathId,
  requireUser,
  sendError,
  storeScope,
  support,
} from "../../../../../shared"

/**
 * POST /admin/ac/support/cases/:id/drafts/:message_id/approve: an admin user
 * marks the draft `outbound_approved`. API keys get 403. Nothing is sent:
 * `customer_message.send` stays at level 0 and is not built.
 *
 * B168-04b (lead DEC): the author of a draft (a single owner who wrote the
 * reply) self-confirms it with {password} after the cooling-off period:
 * 401 step_up_required|step_up_failed, 409 cooling_off_active, and two
 * SELF_CONFIRM audit rows. Without a password the author still gets 403.
 */
const approveBody = z.strictObject({ password: stepUpPassword })
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  const message_id = pathId(req.params.message_id)
  if (!id || !message_id) return notFound(res, "draft")
  const b = parse(approveBody, req.body, res)
  if (!b) return
  try {
    // A password means the caller asks to self-confirm their own draft.
    if (
      b.password !== undefined &&
      !(await stepUp(
        req,
        res,
        {
          user_id: user,
          kind: "support_draft",
          subject_id: message_id,
          store_id: store,
        },
        b.password
      ))
    )
      return
    const message = await support(req).approveDraft(
      store,
      id,
      message_id,
      user,
      { self_confirmed: b.password !== undefined }
    )
    if (b.password !== undefined && message.created_by === user)
      await recordSelfConfirm(req, {
        kind: "support_draft",
        subject_id: message_id,
        actor_id: user,
        store_id: store,
        status: 200,
      })
    res.json({ message })
  } catch (e) {
    sendError(res, e)
  }
}
