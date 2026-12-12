import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { claimBody, pathId, run } from "../../../shared"
import { recordClaimFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/claims: a (simulated) provider's claim of one order; untrusted until verified. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { body: claimBody, status: 201 }, (ctx, body) =>
    recordClaimFlow(ctx, id, body)
  )
}
