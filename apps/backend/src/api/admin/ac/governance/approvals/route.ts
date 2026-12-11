import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { approvalsQuery, governance, parse, sendError } from "../shared"

/**
 * GET /admin/ac/governance/approvals[?store_id&decision&action&limit&offset]:
 * newest first; a pending approval past expiry reads as expired.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(approvalsQuery, req.query, res)
  if (!q) return
  try {
    const approvals = await governance(req).listApprovals(q)
    res.json({ approvals, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}
