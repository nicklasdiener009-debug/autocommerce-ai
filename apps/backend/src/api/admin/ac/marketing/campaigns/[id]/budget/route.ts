import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { budgetBody, pathId, run } from "../../../shared"
import { updateBudgetFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/budget: governed campaign.activate with the new budget bound; admin users only. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { user: true, body: budgetBody }, async (ctx, body) => {
    void body
    return { campaign: await updateBudgetFlow(ctx, id, body) }
  })
}
