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
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  try {
    res.status(201).json({
      setting: await governance(req).setAutonomy(req.body as never, user),
    })
  } catch (e) {
    sendError(res, e)
  }
}
