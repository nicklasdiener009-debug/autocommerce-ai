import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { scoreCandidates } from "../../../../../../lib/research/run"
import { actorOf, deps, parseBody, scoreBody, sendError } from "../../shared"
import { refuseDeletedUser } from "../../../live-actor"

/** POST /admin/ac/research/candidates/score: research-v1 scoring (3 → 4 without disqualifier). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await refuseDeletedUser(req, res))) return
  const body = parseBody(scoreBody, req, res)
  if (!body) return
  try {
    const d = deps(req)
    res.json({
      scoring_version: d.rules.version,
      label: "research score, not a demand forecast",
      ...(await scoreCandidates(d, {
        candidate_ids: body.candidate_ids,
        actor: actorOf(req),
      })),
    })
  } catch (e) {
    sendError(res, e)
  }
}
