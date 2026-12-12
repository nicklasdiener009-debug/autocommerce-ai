import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { marketing, pathId, run } from "../../shared"

/** GET /admin/ac/marketing/plans/:id: the plan with its creatives and proposals. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, {}, async (ctx) => {
    const svc = marketing(req)
    const plan = await svc.getPlan(ctx.store_id, id)
    return {
      plan,
      creatives: await svc.creativesOfPlan(ctx.store_id, id),
      proposals: await svc.listProposals(ctx.store_id, id),
    }
  })
}
