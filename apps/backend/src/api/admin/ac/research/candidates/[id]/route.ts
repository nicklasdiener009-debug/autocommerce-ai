import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, sendError, validId } from "../../shared"

/** GET /admin/ac/research/candidates/:id: candidate, score history (latest first) and assumptions. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id
  if (!validId(res, id, "candidate")) return
  try {
    const d = deps(req)
    const [c] = await d.store.listCandidates(
      { ids: [id] },
      { skip: 0, take: 1 }
    )
    if (!c) {
      res
        .status(404)
        .json({ code: "not_found", message: "candidate not found" })
      return
    }
    const [scores, assumptions] = await Promise.all([
      d.store.listScores(id, 20),
      d.store.listAssumptions([id]),
    ])
    res.json({
      label: "research score, not a demand forecast",
      candidate: c,
      scores,
      assumptions: assumptions.map((a) => ({ ...a, evidence: "assumed" })),
    })
  } catch (e) {
    sendError(res, e)
  }
}
