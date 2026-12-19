import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { createApiKeysWorkflow } from "@medusajs/medusa/core-flows"
import { requireUser } from "../governance/shared"
import { parse, sendError } from "../lifecycle/shared"
import { stepUp, stepUpPassword } from "../self-confirm"

const createBody = z.strictObject({
  title: z.string().trim().min(1).max(255),
  password: stepUpPassword,
})

/**
 * POST /admin/ac/api-keys {title, password} (IR-W2-268 M1): the only way to
 * create a secret API key. A secret key acts as an agent whose launch or
 * publication requests the owner approves in one step, so minting one needs
 * the signed-in admin's password again (step-up behind the login limits):
 * 401 step_up_required|step_up_failed, 429 over the limits. Signed-in admin
 * users only (API keys 403). Answers like Medusa's core route: {api_key}
 * with the token, shown this once. The password is never stored or echoed.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const user_id = actor.id
  const body = parse(createBody, req.body, res)
  if (!body) return
  try {
    const subject = {
      user_id,
      kind: "api_key_create" as const,
      subject_id: "api_key",
      store_id: null,
    }
    if (!(await stepUp(req, res, subject, body.password))) return
    const { result } = await createApiKeysWorkflow(req.scope).run({
      input: {
        api_keys: [{ title: body.title, type: "secret", created_by: user_id }],
      },
    })
    res.status(200).json({ api_key: result[0] })
  } catch (e) {
    sendError(res, e)
  }
}
