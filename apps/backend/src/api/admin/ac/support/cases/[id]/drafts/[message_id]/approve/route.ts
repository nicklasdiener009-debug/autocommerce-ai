import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../../../lifecycle/shared"
import {
  emptyBody,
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
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  const message_id = pathId(req.params.message_id)
  if (!id || !message_id) return notFound(res, "draft")
  if (!parse(emptyBody, req.body, res)) return
  try {
    res.json({
      message: await support(req).approveDraft(store, id, message_id, user),
    })
  } catch (e) {
    sendError(res, e)
  }
}
