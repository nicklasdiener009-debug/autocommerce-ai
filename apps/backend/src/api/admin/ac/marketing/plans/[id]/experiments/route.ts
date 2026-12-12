import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { experimentBody, pathId, run } from "../../../shared"
import { experimentFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/plans/:id/experiments: an experiment design, stored as a proposal only. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(
    req,
    res,
    { body: experimentBody, status: 201 },
    async (ctx, body) => ({
      proposal: await experimentFlow(ctx, id, body),
    })
  )
}
