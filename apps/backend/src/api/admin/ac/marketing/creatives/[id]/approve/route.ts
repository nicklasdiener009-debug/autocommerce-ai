import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { MarketingOpsError } from "../../../../../../../modules/marketing-ops/errors"
import {
  recordSelfConfirm,
  checkStepUp,
  stepUpPassword,
} from "../../../../self-confirm"
import { marketing, pathId, run } from "../../../shared"

/** B168-04b: {password} self-confirms the author's own work (step-up). */
const approveBody = z.strictObject({ password: stepUpPassword })

/** POST /admin/ac/marketing/creatives/:id/approve: admin users only (API keys 403).
 * B168-04b (lead DEC): the author self-confirms with {password} after the
 * cooling-off period (401 step-up, 409 cooling_off_active, two SELF_CONFIRM
 * audit rows); without a password the author still gets 403. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { user: true, body: approveBody }, async (ctx, b) => {
    const self = b.password !== undefined
    if (self) {
      const r = await checkStepUp(
        req,
        {
          user_id: ctx.actor.id,
          kind: "marketing_creative",
          subject_id: id,
          store_id: ctx.store_id,
        },
        b.password!
      )
      if (!r.ok && r.status === 429) {
        res.setHeader("Retry-After", String(Math.max(1, r.retryAfterSeconds)))
        throw new MarketingOpsError("rate_limited", 429, "Too many requests")
      }
      if (!r.ok)
        throw new MarketingOpsError(
          "step_up_failed",
          401,
          "the password check failed"
        )
    }
    const creative = await marketing(req).decideCreative(
      ctx.store_id,
      id,
      "approved",
      ctx.actor.id,
      { self_confirmed: self }
    )
    if (
      self &&
      creative.drafted_by_type === "admin" &&
      creative.drafted_by_id === ctx.actor.id
    )
      await recordSelfConfirm(req, {
        kind: "marketing_creative",
        subject_id: id,
        actor_id: ctx.actor.id,
        store_id: ctx.store_id,
        status: 200,
      })
    return { creative }
  })
}
