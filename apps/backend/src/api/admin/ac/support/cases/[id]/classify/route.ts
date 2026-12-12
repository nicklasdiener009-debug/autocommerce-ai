import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { classifyCase } from "../../../../../../../lib/support/pipeline"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  actorOf,
  emptyBody,
  pathId,
  sendError,
  storeScope,
  support,
} from "../../../shared"
import { refuseDeletedUser } from "../../../../live-actor"

/** POST /admin/ac/support/cases/:id/classify: deterministic classification and escalation (5.4). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  if (!parse(emptyBody, req.body, res)) return
  try {
    res.json({
      case: await classifyCase(support(req), store, id, actorOf(req)),
    })
  } catch (e) {
    sendError(res, e)
  }
}
