import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../../../lifecycle/shared"
import {
  pathId,
  rejectBody,
  requireUser,
  sendError,
  storeScope,
  support,
} from "../../../../../shared"

/** POST /admin/ac/support/cases/:id/drafts/:message_id/reject {reason}: admin user only; the second rejection escalates. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  const message_id = pathId(req.params.message_id)
  if (!id || !message_id) return notFound(res, "draft")
  const body = parse(rejectBody, req.body, res)
  if (!body) return
  try {
    res.json(
      await support(req).rejectDraft(store, id, message_id, body.reason, user)
    )
  } catch (e) {
    sendError(res, e)
  }
}
