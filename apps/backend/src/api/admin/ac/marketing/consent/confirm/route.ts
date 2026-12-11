import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { confirmBody, run } from "../../shared"
import { confirmFlow } from "../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/consent/confirm: confirms a pending signup with its token. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: confirmBody }, (ctx, body) => confirmFlow(ctx, body))
}
