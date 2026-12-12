import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { generateDraft } from "../../../../../../../lib/support/pipeline"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  actorOf,
  emptyBody,
  orderFacts,
  pathId,
  sendError,
  storeScope,
  support,
} from "../../../shared"
import { refuseDeletedUser } from "../../../../live-actor"

/**
 * POST /admin/ac/support/cases/:id/drafts: composes an `outbound_draft` from
 * approved knowledge and verified order facts (5.4). 409 `draft_blocked`
 * when the composed text has prohibited content (nothing stored).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  if (!parse(emptyBody, req.body, res)) return
  try {
    res
      .status(201)
      .json(
        await generateDraft(
          support(req),
          orderFacts(req),
          store,
          id,
          actorOf(req)
        )
      )
  } catch (e) {
    sendError(res, e)
  }
}
