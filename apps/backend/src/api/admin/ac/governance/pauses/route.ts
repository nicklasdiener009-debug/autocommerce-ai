import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  governance,
  parse,
  pausesQuery,
  requireUser,
  sendError,
} from "../shared"

/** GET /admin/ac/governance/pauses[?active_only&history&limit&offset]. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(pausesQuery, req.query, res)
  if (!q) return
  try {
    const out = await governance(req).listPauses({
      active_only: q.active_only === "true",
      history: q.history === "true",
      limit: q.limit,
      offset: q.offset,
    })
    res.json(out)
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/governance/pauses {scope, target?, reason}: activate a pause
 * (6.5). Over HTTP this is an admin user's decision (2.1, API keys 403);
 * system actors and agents pause through the service.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  try {
    res
      .status(201)
      .json({ pause: await governance(req).setPause(req.body as never, user) })
  } catch (e) {
    sendError(res, e)
  }
}
