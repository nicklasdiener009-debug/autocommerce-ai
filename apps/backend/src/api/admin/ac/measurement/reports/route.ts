import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  buildMeasurement,
  cartCountsWiring,
} from "../../../../../lib/analytics/read"
import { parse } from "../../lifecycle/shared"
import {
  analytics,
  reportBody,
  reportView,
  requireStore,
  requireUser,
  sendError,
  source,
} from "../shared"

/**
 * POST /admin/ac/measurement/reports: computes the measurement now and
 * stores it, so it reads the same later. Signed-in admin users only. The
 * stored body holds product, store and market only; storage refuses an
 * order, cart, customer or line identifier.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = parse(reportBody, req.body, res)
  if (!body) return
  try {
    if (!(await requireStore(req, res, body.store_id))) return
    const m = await buildMeasurement(
      source(req),
      body,
      new Date(),
      await cartCountsWiring(req.scope, body.store_id)
    )
    const row = await analytics(req).storeReport({
      store_id: m.store_id,
      market: m.market,
      period_from: m.period_start,
      // Last instant of the period: `period_to` is inclusive.
      period_to: new Date(Date.parse(m.period_end) - 1),
      rule_version: m.rule_version,
      body: m as unknown as Record<string, unknown>,
    })
    res.status(201).json({ report: reportView(row) })
  } catch (e) {
    sendError(res, e)
  }
}
