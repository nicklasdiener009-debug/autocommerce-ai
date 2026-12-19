import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { refreshInviteTokensWorkflow } from "@medusajs/medusa/core-flows"
import { ROUTE_ID, notFound, parse, sendError } from "../../../lifecycle/shared"
import { stepUp, stepUpPassword } from "../../../self-confirm"
import { requireUser } from "../../../governance/shared"

const resendBody = z.strictObject({ password: stepUpPassword })

/**
 * POST /admin/ac/invites/:id/resend {password} (IR-W2-270 M1): issues a
 * fresh invite token, so it needs the password again like creating one.
 * 404 unknown invite, 401/429 step-up, API keys 403. Answers {invite}.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const user_id = actor.id
  const id = req.params.id ?? ""
  if (!ROUTE_ID.test(id)) return notFound(res, "invite")
  const body = parse(resendBody, req.body, res)
  if (!body) return
  try {
    const [found] = await req.scope
      .resolve(Modules.USER)
      .listInvites({ id }, { take: 1 })
    if (!found) return notFound(res, "invite")
    const subject = {
      user_id,
      kind: "invite_create" as const,
      subject_id: id,
      store_id: null,
    }
    if (!(await stepUp(req, res, subject, body.password))) return
    const { result } = await refreshInviteTokensWorkflow(req.scope).run({
      input: { invite_ids: [id] },
    })
    res.status(200).json({ invite: result[0] })
  } catch (e) {
    sendError(res, e)
  }
}
