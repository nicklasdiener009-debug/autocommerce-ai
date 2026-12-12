import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { activateFlow } from "../../../../../../../workflows/marketing-ops/flows"
import { resolveClock } from "../../../../../../../workflows/marketing-ops/sources"
import {
  actorOf,
  approvalBody,
  parse,
  pathId,
  requireUser,
  sendError,
  storeScope,
} from "../../../shared"

/**
 * POST /admin/ac/marketing/campaigns/:id/activate {approval_id?}: admin users
 * only. Governance `campaign.activate` (budget advertising) decides; a block
 * answers 403 governance_denied or approval_required (with the approval
 * request id) and leaves the campaign scheduled.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Actor first (AG-015-27): an API key or a deleted user gets 403 before scope or body.
  if (!(await requireUser(req, res))) return
  const id = pathId(req, res)
  if (!id) return
  const store_id = await storeScope(req, res)
  if (!store_id) return
  const body = parse(approvalBody, req.body, res)
  if (!body) return
  try {
    const r = await activateFlow(
      {
        container: req.scope,
        store_id,
        actor: actorOf(req),
        now: resolveClock(req.scope).now(),
      },
      id,
      body
    )
    const a = r.authorization
    if (r.outcome === "blocked" && a && a.decision !== "allow") {
      res.status(403).json({
        code:
          a.decision === "require_approval"
            ? "approval_required"
            : "governance_denied",
        message: `governance answered ${a.decision}`,
        reasons: a.reasons,
        ...(a.decision === "require_approval"
          ? { approval_request_id: a.approval_request_id }
          : {}),
        campaign: r.campaign,
      })
      return
    }
    res.json({
      campaign: r.campaign,
      outcome: r.outcome,
      mock_sends: r.mock_sends ?? null,
      label: "SIMULATED",
    })
  } catch (e) {
    sendError(res, e)
  }
}
