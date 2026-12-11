import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { run, signupBody } from "../../shared"
import { signupFlow } from "../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/consent/signups: double opt-in request (mock confirmation mail). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(req, res, { body: signupBody, status: 201 }, (ctx, body) => signupFlow(ctx, body))
}
