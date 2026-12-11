import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { run, suppressBody } from "../shared"
import { suppressFlow } from "../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/suppressions: suppress a subject (bounce, complaint, admin, legal). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: suppressBody, status: 201 }, (ctx, body) =>
    suppressFlow(ctx, body)
  )
}
