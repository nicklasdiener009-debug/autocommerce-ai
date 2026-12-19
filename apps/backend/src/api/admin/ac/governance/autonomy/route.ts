import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  autonomyQuery,
  governance,
  parse,
  requireUser,
  sendError,
} from "../shared"

/** GET /admin/ac/governance/autonomy[?action&store_id&history&limit&offset]: latest per scope, or history. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(autonomyQuery, req.query, res)
  if (!q) return
  try {
    const settings = await governance(req).listAutonomy({
      ...q,
      history: q.history === "true",
    })
    res.json({ settings, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/governance/autonomy {action, agent_id?, store_id?, market?,
 * supplier_id?, risk?, level, max_amount_minor?, currency?, decision_ref?}:
 * append-only (6.5), admin user only; level >= 3 for an external or
 * financial action needs an owner decision_ref.
 *
 * B168-04b (lead DEC): a governance change never applies in one click. Any
 * level above 0 answers 202 with a pending change, confirmed after 15
 * minutes on approvals/:id/confirm-change with the typed phrase and the
 * password. Level 0 (autonomy off) is a safety step and applies at once.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = (req.body ?? {}) as Record<string, unknown>
  try {
    if (body.level === 0) {
      res.status(201).json({
        setting: await governance(req).setAutonomy(body as never, user),
      })
      return
    }
    res.status(202).json({
      pending_change: await governance(req).requestCriticalChange(
        "governance_change",
        body,
        user
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
