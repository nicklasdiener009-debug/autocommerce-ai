import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { adminReconcileBody, pathId, run } from "../../../../shared"
import { adminReconcileFlow } from "../../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/reconcile/resolve: admin users record the outcome with evidence. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(
    req,
    res,
    { user: true, body: adminReconcileBody },
    async (ctx, body) => ({
      campaign: await adminReconcileFlow(ctx, id, body),
    })
  )
}
