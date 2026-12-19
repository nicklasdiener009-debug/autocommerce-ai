import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { finderRow } from "../../../../../lib/research/finder"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deps, intQuery, requireUser, sendError } from "../shared"

/**
 * GET /admin/ac/research/finder[?limit&offset]: product finder rows, best
 * score first within the page (candidate, latest stored score, supplier
 * cost, price, margin, lifecycle state). Read-only; it never scores,
 * validates, prices or approves (those stay on their own routes). Signed-in
 * admin user only (an API key is refused: 403).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!(await requireUser(req, res))) return
  try {
    const d = deps(req)
    const take = intQuery(req.query.limit, 50, 1, 100)
    const skip = intQuery(req.query.offset, 0, 0, 1_000_000)
    const candidates = await d.store.listCandidates(
      { status: ["candidate", "evaluated", "disqualified"] },
      { skip, take }
    )
    const latest = await d.store.latestScores(candidates.map((c) => c.id))
    const rows = await Promise.all(
      candidates.map(async (c) =>
        finderRow(
          c,
          latest.get(c.id) ?? null,
          await d.lifecycle.currentState(c.link_id)
        )
      )
    )
    // Product titles (display only); a failed lookup leaves the title null.
    const titles = new Map<string, string>()
    try {
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "title"],
        filters: { id: rows.map((r) => r.product_id) },
      })
      for (const p of data ?? [])
        if (typeof p.title === "string") titles.set(p.id, p.title.slice(0, 200))
    } catch {
      /* titles are optional */
    }
    for (const r of rows) r.title = titles.get(r.product_id) ?? null
    rows.sort((a, b) => (b.score?.total ?? -1) - (a.score?.total ?? -1))
    res.json({
      label: "research score, not a demand forecast",
      rows,
      limit: take,
      offset: skip,
    })
  } catch (e) {
    sendError(res, e)
  }
}
