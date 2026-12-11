import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { approvalBody, pathId, run } from "../../../shared"
import { resumeFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/resume: governed campaign.activate; admin users only. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { user: true, body: approvalBody }, async (ctx, body) => {
    void body
    return { campaign: await resumeFlow(ctx, id, body) }
  })
}
