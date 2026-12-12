import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  buildMeasurement,
  cartCountsWiring,
} from "../../../../../lib/analytics/read"
import { parse } from "../../lifecycle/shared"
import { productsQuery, requireStore, sendError, source } from "../shared"

/**
 * GET /admin/ac/measurement/products?store_id&market&from&to: numbers per
 * product for one store, market and Amsterdam period, computed now and not
 * stored. Read-only.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(productsQuery, req.query, res)
  if (!q) return
  try {
    if (!(await requireStore(req, res, q.store_id))) return
    res.json({
      measurement: await buildMeasurement(
        source(req),
        q,
        new Date(),
        await cartCountsWiring(req.scope, q.store_id)
      ),
    })
  } catch (e) {
    sendError(res, e)
  }
}
