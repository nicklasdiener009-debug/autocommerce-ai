import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { generateCandidates } from "../../../../../../lib/research/run"
import {
  requireActiveActor,
  actorOf,
  deps,
  generateBody,
  parseBody,
  sendError,
} from "../../shared"

/** POST /admin/ac/research/candidates/generate: idempotent candidate generation (2 → 3). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await requireActiveActor(req, res))) return
  if (!parseBody(generateBody, req, res)) return
  try {
    res.json(await generateCandidates(deps(req), actorOf(req)))
  } catch (e) {
    sendError(res, e)
  }
}
