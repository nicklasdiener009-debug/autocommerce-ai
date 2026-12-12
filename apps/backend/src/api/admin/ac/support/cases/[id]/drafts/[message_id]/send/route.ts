import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../../../lifecycle/shared"
import {
  pathId,
  requireUser,
  sendBody,
  sendError,
  storeScope,
} from "../../../../../shared"
import { replySendDeps } from "../../../../../send-deps"
import { sendSupportReply } from "../../../../../../../../../lib/support/reply-send"

/**
 * POST /admin/ac/support/cases/:id/drafts/:message_id/send
 * {confirm_injection_review?, approval_id?}: sends an approved staff reply
 * to the case's own verified contact address (AG-010-36). Signed-in admin
 * users only (API keys 403); store scope from the header (another store's
 * case is 404). Every check of lib/support/reply-send.ts runs first and
 * nothing is sent on a refusal: paused 409, unverified contact or identity
 * 409, copy check 409, steering markers without confirmation 409,
 * governance deny 403 / approval 202 / unavailable 503. A sent reply
 * answers its recorded outcome again (replayed: true), never a second mail.
 * Simulation unless MAIL_TRANSPORT=smtp (the existing live-send switch).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  const message_id = pathId(req.params.message_id)
  if (!id || !message_id) return notFound(res, "reply")
  const b = parse(sendBody, req.body ?? {}, res)
  if (!b) return
  try {
    const r = await sendSupportReply(replySendDeps(req), {
      store_id: store,
      case_id: id,
      message_id,
      user_id: user,
      confirm_injection_review: b.confirm_injection_review,
      approval_id: b.approval_id,
    })
    res.status(r.status).json(r.body)
  } catch (e) {
    sendError(res, e)
  }
}
