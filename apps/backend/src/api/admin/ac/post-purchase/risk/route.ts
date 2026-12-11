import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { screenOrderRisk } from "../../../../../workflows/post-purchase/flows"
import {
  parseScoped,
  postPurchaseService,
  requireUser,
  riskAssessBody,
  riskListQuery,
  sendError,
} from "../shared"

/** GET /admin/ac/post-purchase/risk?store_id&order_id&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await parseScoped(riskListQuery, req.query, req, res)
  if (!q) return
  try {
    res.json({ assessments: await postPurchaseService(req).listRiskResults(q) })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/post-purchase/risk {store_id, order_id} (admin user):
 * screens the order with the deterministic rules; `risk_review` opens an
 * exception. 201 new result, 200 same facts as before.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = await parseScoped(riskAssessBody, req.body, req, res)
  if (!body) return
  try {
    const r = await screenOrderRisk(req.scope, {
      ...body,
      actor: { type: "admin", id: user },
    })
    res.status(r.created ? 201 : 200).json({ assessment: r.assessment })
  } catch (e) {
    sendError(res, e)
  }
}
