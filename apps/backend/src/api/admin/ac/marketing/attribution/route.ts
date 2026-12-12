import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { attributionQuery, parse, run } from "../shared"
import { attributionFlow } from "../../../../../workflows/marketing-ops/flows"

/** GET /admin/ac/marketing/attribution[?plan_id]: provider-reported vs verified paid orders; never causal. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(attributionQuery, req.query, res)
  if (!q) return
  await run(req, res, {}, async (ctx) => ({
    attribution: await attributionFlow(ctx, { plan_id: q.plan_id }),
  }))
}
