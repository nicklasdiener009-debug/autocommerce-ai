import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  actorOf,
  noteBody,
  pathId,
  sendError,
  storeScope,
  support,
} from "../../../shared"
import { refuseDeletedUser } from "../../../../live-actor"

/** POST /admin/ac/support/cases/:id/notes {body}: an internal note, never shown to the customer. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  const body = parse(noteBody, req.body, res)
  if (!body) return
  try {
    res.status(201).json({
      message: await support(req).addInternalNote(
        store,
        id,
        body.body,
        actorOf(req)
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
