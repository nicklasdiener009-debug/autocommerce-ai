import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emptyBody, pathId, run } from "../../../shared"
import { pauseFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/pause: not governed: pausing stops spend; API keys may pause. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { user: false, body: emptyBody }, async (ctx, body) => {
    void body
    return { campaign: await pauseFlow(ctx, id) }
  })
}
