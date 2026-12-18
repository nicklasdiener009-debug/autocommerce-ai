import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  actorOf,
  escalateBody,
  pathId,
  sendError,
  storeScope,
  support,
} from "../../../shared"
import { refuseDeletedUser } from "../../../../live-actor"

/** POST /admin/ac/support/cases/:id/escalate {reasons}: manual escalation with fixed reason codes. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "support case")
  const body = parse(escalateBody, req.body, res)
  if (!body) return
  try {
    res.json({
      case: await support(req).escalateCase(
        store,
        id,
        body.reasons,
        actorOf(req)
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
