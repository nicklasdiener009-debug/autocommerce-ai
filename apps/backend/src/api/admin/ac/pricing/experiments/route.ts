import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { experimentBody } from "../../../../../modules/pricing/rules"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../workflows/pricing/store-prices"
import { parse, requireUser, sendError, storeQuery } from "../shared"

/** GET /admin/ac/pricing/experiments?store_id */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(storeQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      experiments: await pricingService(req.scope).listExperiments(q.store_id),
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/pricing/experiments (admin user): an experiment design,
 * status `design`. Designs never run in v1 (start needs an approved
 * decision).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(experimentBody, req.body, res)
  if (!body) return
  try {
    await resolveStorePrices(req.scope).store(body.store_id)
    res.status(201).json({
      experiment: await pricingService(req.scope).createExperiment({
        ...body,
        created_by: actor.id,
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
