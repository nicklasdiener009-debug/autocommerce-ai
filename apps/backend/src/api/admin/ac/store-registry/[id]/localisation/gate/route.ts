import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  registry,
  storeView,
} from "../../../../../../../workflows/store-registry"
import { parse, pathId, routeId, sendError } from "../../../shared"

/**
 * GET /admin/ac/store-registry/:id/localisation/gate?product_id — whether the
 * product's text may be published in this store: every store language must
 * be `reviewed` (no auto-publish of machine drafts).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const q = parse(z.strictObject({ product_id: routeId }), req.query, res)
  if (!q) return
  try {
    await storeView(req.scope, id)
    res.json({
      gate: await registry(req.scope).localisationGate(id, q.product_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}
