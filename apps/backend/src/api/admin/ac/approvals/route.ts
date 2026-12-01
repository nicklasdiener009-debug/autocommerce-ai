import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  approvalsQuery,
  lifecycle,
  parse,
  sendError,
} from "../lifecycle/shared"

/**
 * GET /admin/ac/approvals[?subject_type&subject_id&decision&limit&offset]:
 * newest first; `decision` is as read now (expired past `expires_at`).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(approvalsQuery, req.query, res)
  if (!q) return
  try {
    const { limit = 50, offset = 0, ...filter } = q
    const { approvals, count } = await lifecycle(req).listApprovals(filter, {
      limit,
      offset,
    })
    res.json({ approvals, count, limit, offset })
  } catch (e) {
    sendError(res, e)
  }
}
