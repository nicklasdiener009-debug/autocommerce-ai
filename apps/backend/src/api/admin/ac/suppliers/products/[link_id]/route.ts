import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ROUTE_ID, deps, notFound, sendError } from "../../shared"

/** GET /admin/ac/suppliers/products/:link_id: link, identifiers, provenance, quality. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!ROUTE_ID.test(req.params.link_id ?? "")) return notFound(res, "link")
  try {
    const d = deps(req)
    const link = await d.ports.links.getLink(req.params.link_id)
    if (!link) return notFound(res, "link")
    const [quality] = await d.store.listQualityScores({
      link_ids: [link.id],
      take: 1,
    })
    res.json({ link, quality: quality ?? null })
  } catch (e) {
    sendError(res, e)
  }
}
