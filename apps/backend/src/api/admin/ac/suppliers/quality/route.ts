import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { deps, intQuery, sendError, validSupplierId } from "../shared"

/**
 * GET /admin/ac/suppliers/quality[?supplier_id&max_score&limit&offset]:
 * stored scores, lowest first, with components and rules version. Read-only.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.query.supplier_id
  if (sid !== undefined && !validSupplierId(sid)) {
    res
      .status(400)
      .json({ code: "invalid_request", message: "supplier_id: invalid" })
    return
  }
  try {
    const scores = await deps(req).store.listQualityScores({
      supplier_id: sid as string | undefined,
      max_score:
        req.query.max_score === undefined
          ? undefined
          : intQuery(req.query.max_score, 100, 0, 100),
      take: intQuery(req.query.limit, 50, 1, 200),
      skip: intQuery(req.query.offset, 0, 0, 1_000_000),
    })
    res.json({ scores })
  } catch (e) {
    sendError(res, e)
  }
}
