import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { run, unsubscribeBody } from "../../shared"
import { unsubscribeFlow } from "../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/consent/unsubscribe: suppression and withdrawal in one step (stopping is always allowed). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: unsubscribeBody }, (ctx, body) =>
    unsubscribeFlow(ctx, body)
  )
}
