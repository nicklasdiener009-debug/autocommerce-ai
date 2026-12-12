import { randomUUID } from "node:crypto"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../../lib/log"
import {
  consentHashKey,
  subjectKey,
} from "../../../../../../lib/marketing-ops/consent"
import { checkLimit, sendRateLimited } from "../../../../../../lib/rate-limit"
import {
  RECEIVED,
  SELF_SERVICE_ACTOR_ID,
  selfServiceEmailLimiter,
  signupBody,
  signupCooldownLimiter,
} from "../../../../../../lib/self-service"
import { signupFlow } from "../../../../../../workflows/marketing-ops/flows"
import { begin, parseBody } from "../../../self-service/shared"

const UNAVAILABLE = {
  code: "signup_unavailable",
  message: "newsletter sign-up is not available",
}

/**
 * POST /store/ac/marketing/consent/signup (commerce-operations.md 15).
 * Double opt-in request; the token goes only into the confirmation mail
 * (mock outbox). Always 202 `received`, whatever the address's state.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(signupBody, req, res)
  if (!body) return
  const key = consentHashKey()
  let subject: string
  try {
    if (!key) throw new Error("no key")
    subject = subjectKey(ctx.store, body.email, key)
  } catch {
    ctx.logger.error(formatLog("self-service", "signup.unavailable", {}))
    res.status(503).json(UNAVAILABLE)
    return
  }
  const perAddress = await checkLimit(
    selfServiceEmailLimiter,
    subject,
    ctx.logger
  )
  if (!perAddress.allowed) {
    sendRateLimited(res, perAddress.retryAfterSeconds)
    return
  }
  // One confirmation mail per address and store per cooldown (IR-W2-54 L1):
  // a repeat neither writes nor mails, so earlier links stay valid.
  const fresh = await checkLimit(signupCooldownLimiter, subject, ctx.logger)
  if (!fresh.allowed) {
    ctx.logger.info(
      formatLog("self-service", "signup.cooldown", { store_id: ctx.store })
    )
    res.status(202).json(RECEIVED)
    return
  }
  const out = await signupFlow(
    {
      container: req.scope as any,
      store_id: ctx.store,
      actor: { type: "system", id: SELF_SERVICE_ACTOR_ID },
    },
    {
      address: body.email,
      source: "signup_form",
      evidence_ref: `storefront_signup:${Date.now()}:${randomUUID()}`,
    }
  )
  ctx.logger.info(
    formatLog("self-service", "signup.received", {
      store_id: ctx.store,
      simulated: out.simulated,
    })
  )
  res.status(202).json(RECEIVED)
}
