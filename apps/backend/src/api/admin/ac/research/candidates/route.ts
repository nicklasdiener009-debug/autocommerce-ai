import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, intQuery, sendError } from "../shared"

const STATUSES = ["candidate", "evaluated", "disqualified", "archived"] as const

/** GET /admin/ac/research/candidates[?status&limit&offset]: candidates with their latest score. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const status = req.query.status
  if (
    status !== undefined &&
    !STATUSES.includes(status as (typeof STATUSES)[number])
  ) {
    res
      .status(400)
      .json({ code: "invalid_request", message: "status: invalid" })
    return
  }
  try {
    const d = deps(req)
    const take = intQuery(req.query.limit, 50, 1, 200)
    const skip = intQuery(req.query.offset, 0, 0, 1_000_000)
    const candidates = await d.store.listCandidates(
      status ? { status: [status as (typeof STATUSES)[number]] } : {},
      { skip, take }
    )
    const latest = await d.store.latestScores(candidates.map((c) => c.id))
    res.json({
      label: "research score, not a demand forecast",
      candidates: candidates.map((c) => {
        const s = latest.get(c.id)
        return {
          ...c,
          latest_score: s
            ? {
                id: s.id,
                scoring_version: s.scoring_version,
                total: s.total,
                confidence: s.confidence,
                disqualifiers: s.disqualifiers,
                computed_at: s.computed_at,
              }
            : null,
        }
      }),
      limit: take,
      offset: skip,
    })
  } catch (e) {
    sendError(res, e)
  }
}
