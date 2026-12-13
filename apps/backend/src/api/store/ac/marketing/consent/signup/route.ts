import { randomUUID } from "node:crypto"
import { Modules } from "@medusajs/framework/utils"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../../lib/log"
import {
  ConsentRuleError,
  consentHashKey,
  subjectKey,
} from "../../../../../../lib/marketing-ops/consent"
import {
  checkLimit,
  peekLimit,
  sendRateLimited,
} from "../../../../../../lib/rate-limit"
import { MarketingOpsError } from "../../../../../../modules/marketing-ops/errors"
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
  } catch (e) {
    // B137-02: an address the canonical form refuses (another script) is
    // the caller's error, not an outage.
    if (e instanceof ConsentRuleError && e.code === "invalid_address") {
      res
        .status(400)
        .json({ code: "invalid_request", message: "email is invalid" })
      return
    }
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
  // a repeat neither writes nor mails, so earlier links stay valid. Peek,
  // flow and count run under one lock per address, so concurrent requests
  // cannot all mail (IR-W2-83 M3), and the cooldown is only used up once the
  // request went through: a customer refused during a pause can sign up again
  // after it is lifted.
  type Outcome = "sent" | "cooldown" | "paused"
  let started = false
  let result: { outcome: Outcome; simulated?: boolean }
  try {
    result = await req.scope.resolve(Modules.LOCKING).execute(
      `ac:self-service-signup:${subject}`,
      async () => {
        started = true
        const fresh = await peekLimit(
          signupCooldownLimiter,
          subject,
          ctx.logger
        )
        if (!fresh.allowed) return { outcome: "cooldown" as Outcome }
        try {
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
          await checkLimit(signupCooldownLimiter, subject, ctx.logger)
          return { outcome: "sent" as Outcome, simulated: out.simulated }
        } catch (e) {
          // A customer_messages (or wider) pause means no confirmation mail
          // can go out and nothing was written: say the sign-up is
          // unavailable instead of promising a mail.
          if (e instanceof MarketingOpsError && e.code === "paused")
            return { outcome: "paused" as Outcome }
          throw e
        }
      },
      { timeout: 5 }
    )
  } catch (e) {
    // The lock was not free in time: a request for this address is running.
    if (started) throw e
    ctx.logger.info(
      formatLog("self-service", "signup.cooldown", { store_id: ctx.store })
    )
    res.status(202).json(RECEIVED)
    return
  }
  if (result.outcome === "cooldown") {
    ctx.logger.info(
      formatLog("self-service", "signup.cooldown", { store_id: ctx.store })
    )
    res.status(202).json(RECEIVED)
    return
  }
  if (result.outcome === "paused") {
    ctx.logger.info(
      formatLog("self-service", "signup.paused", { store_id: ctx.store })
    )
    res.status(503).json(UNAVAILABLE)
    return
  }
  const out = result
  ctx.logger.info(
    formatLog("self-service", "signup.received", {
      store_id: ctx.store,
      simulated: out.simulated,
    })
  )
  res.status(202).json(RECEIVED)
}
