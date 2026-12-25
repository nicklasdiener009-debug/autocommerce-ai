import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { createInvitesWorkflow } from "@medusajs/medusa/core-flows"
import { parse, sendError } from "../lifecycle/shared"
import { stepUp, stepUpPassword } from "../self-confirm"
import { requireUser } from "../governance/shared"

const createBody = z.strictObject({
  email: z.string().trim().email().max(254),
  password: stepUpPassword,
})

/**
 * POST /admin/ac/invites {email, password} (IR-W2-270 M1): the only way to
 * invite an admin. The invite token makes a second admin whose launch or
 * publication requests the owner approves in one step, so issuing one needs
 * the signed-in admin's password again (step-up behind the login limits):
 * 401 step_up_required|step_up_failed, 429 over the limits. Signed-in admin
 * users only (API keys 403). Answers {invite} with its token, like Medusa's
 * core route. The password is never stored or echoed.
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
      kind: "invite_create" as const,
      subject_id: "invite",
      store_id: null,
    }
    if (!(await stepUp(req, res, subject, body.password))) return
    const { result } = await createInvitesWorkflow(req.scope).run({
      input: { invites: [{ email: body.email }] },
    })
    res.status(200).json({ invite: result[0] })
  } catch (e) {
    sendError(res, e)
  }
}
