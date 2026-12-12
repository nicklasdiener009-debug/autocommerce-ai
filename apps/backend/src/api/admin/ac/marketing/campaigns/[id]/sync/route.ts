import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emptyBody, pathId, run } from "../../../shared"
import { syncCampaignFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/sync: drift, delayed spend settlement and provider conversions now. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { body: emptyBody }, async (ctx) => ({
    sync: await syncCampaignFlow(ctx, id),
  }))
}
