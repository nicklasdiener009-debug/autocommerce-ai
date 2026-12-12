import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { creativeBody, run } from "../shared"
import { createCreativeFlow } from "../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/creatives: stores a creative with provenance and its claim check. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(
    req,
    res,
    { body: creativeBody, status: 201 },
    async (ctx, body) => ({
      creative: await createCreativeFlow(ctx, body),
    })
  )
}
