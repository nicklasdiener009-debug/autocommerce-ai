import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { marketing, pathId, run } from "../../shared"

/** GET /admin/ac/marketing/campaigns/:id: the campaign (labelled SIMULATED) and its audit history. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, {}, async (ctx) => {
    const svc = marketing(req)
    const campaign = await svc.getCampaign(ctx.store_id, id)
    return {
      campaign,
      label: campaign.kind === "simulation" ? "SIMULATED" : null,
      events: await svc.campaignHistory(ctx.store_id, id),
    }
  })
}
