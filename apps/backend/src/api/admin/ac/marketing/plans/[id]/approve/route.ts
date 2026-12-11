import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emptyBody, marketing, pathId, run } from "../../../shared"

/** POST /admin/ac/marketing/plans/:id/approve: admin users only (API keys 403). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { user: true, body: emptyBody }, async (ctx) => ({
    plan: await marketing(req).decidePlan(
      ctx.store_id,
      id,
      "approved",
      ctx.actor.id
    ),
  }))
}
