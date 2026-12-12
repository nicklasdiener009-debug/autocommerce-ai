import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emptyBody, pathId, run } from "../../../shared"
import { recommendationsFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** GET /admin/ac/marketing/plans/:id/recommendations: proposals computed now (nothing executes). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, {}, (ctx) => recommendationsFlow(ctx, id, false))
}

/** POST /admin/ac/marketing/plans/:id/recommendations: computes and stores them as proposals. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { body: emptyBody, status: 201 }, (ctx) =>
    recommendationsFlow(ctx, id, true)
  )
}
