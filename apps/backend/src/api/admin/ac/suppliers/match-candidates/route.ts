import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, intQuery, sendError } from "../shared"

const STATUSES = ["proposed", "confirmed_same", "different", "ignored"] as const

/** GET /admin/ac/suppliers/match-candidates[?status=proposed]: possible same products. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const status = req.query.status
  if (status !== undefined && !STATUSES.includes(status as any)) {
    res
      .status(400)
      .json({ code: "invalid_request", message: "status: invalid" })
    return
  }
  try {
    const candidates = await deps(req).ports.links.listMatchCandidates({
      status: status as (typeof STATUSES)[number] | undefined,
      take: intQuery(req.query.limit, 50, 1, 200),
    })
    res.json({ candidates })
  } catch (e) {
    sendError(res, e)
  }
}
