import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  marketing,
  parse,
  planBody,
  plansQuery,
  run,
  storeScope,
  sendError,
} from "../shared"
import { createPlanFlow } from "../../../../../workflows/marketing-ops/flows"

/** GET /admin/ac/marketing/plans[?status&product_id&limit&offset]: the store's plans. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(plansQuery, req.query, res)
  if (!q) return
  const { limit, offset, ...filter } = q
  try {
    res.json({
      ...(await marketing(req).listPlans(store, filter, { limit, offset })),
      limit,
      offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/marketing/plans: a draft plan for a validated, profitable product (409 plan_not_eligible otherwise). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: planBody, status: 201 }, async (ctx, body) => {
    const r = await createPlanFlow(ctx, body)
    return { plan: r.plan, created: r.created }
  })
}
