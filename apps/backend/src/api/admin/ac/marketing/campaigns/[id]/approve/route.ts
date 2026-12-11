import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emptyBody, pathId, run } from "../../../shared"
import { stepCampaign } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/approve (admin users only; API keys 403). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { user: true, body: emptyBody }, async (ctx) => ({
    campaign: await stepCampaign(ctx, id, "approve"),
  }))
}
