import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emptyBody, pathId, run } from "../../../shared"
import { reconcileFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/reconcile: looks the campaign up at the provider by idempotency key. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { body: emptyBody }, async (ctx) => ({
    campaign: await reconcileFlow(ctx, id),
  }))
}
