import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ROUTE_ID,
  deps,
  matchDecisionBody,
  notFound,
  parseBody,
  requireUser,
  sendError,
} from "../../shared"

/**
 * POST /admin/ac/suppliers/match-candidates/:id { decision }: records the
 * operator's decision only; products are never merged (section 7.1).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!ROUTE_ID.test(req.params.id ?? "")) return notFound(res, "candidate")
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parseBody(matchDecisionBody, req, res)
  if (!body) return
  try {
    const c = await deps(req).ports.links.decideMatchCandidate(
      req.params.id,
      body.decision,
      { actor_id: actor }
    )
    if (!c) return notFound(res, "candidate")
    res.json({ candidate: c })
  } catch (e) {
    sendError(res, e)
  }
}
