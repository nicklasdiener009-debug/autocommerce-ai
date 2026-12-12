import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { SUBJECT_KEY } from "../../../../../../lib/marketing-ops/consent"
import {
  checkLimit,
  clientIpKey,
  peekLimit,
  sendRateLimited,
} from "../../../../../../lib/rate-limit"
import { MarketingOpsError } from "../../../../../../modules/marketing-ops/errors"
import { confirmFlow } from "../../../../../../workflows/marketing-ops/flows"
import { consentConfirmFailIpLimiter } from "../../../rate-limits"

/**
 * POST /store/ac/marketing/consent/confirm {store_id, subject_key, token}
 * (SEC-0915-21). The person opens the link from the double opt-in mail and
 * the storefront posts it here. This is the only way to confirm marketing
 * consent: there is no admin route, and the module refuses a confirm by any
 * actor but `customer`. The store must be one of the publishable key's sales
 * channels. Every failure (unknown store, wrong, used or expired token)
 * answers the same 400, so the route reveals no consent state; failures are
 * limited per client IP (fail closed).
 */

const body = z.strictObject({
  store_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  subject_key: z.string().regex(SUBJECT_KEY),
  token: z.string().min(16).max(200),
})

const FAILED = {
  code: "confirmation_failed",
  message: "this confirmation link is not valid or has expired",
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const parsed = body.safeParse(req.body)
  const channels: string[] =
    (req as { publishable_key_context?: { sales_channel_ids?: string[] } })
      .publishable_key_context?.sales_channel_ids ?? []
  // L-1: a client already over its failure limit gets 429 before any token
  // is evaluated, so a correct guess cannot slip through.
  const ipKey = clientIpKey(req)
  const pre = await peekLimit(consentConfirmFailIpLimiter, ipKey, logger)
  if (!pre.allowed) {
    sendRateLimited(res, pre.retryAfterSeconds)
    return
  }
  if (parsed.success && channels.includes(parsed.data.store_id)) {
    try {
      const out = await confirmFlow(req.scope, parsed.data.store_id, {
        subject_key: parsed.data.subject_key,
        token: parsed.data.token,
      })
      res.status(200).json({ status: out.status })
      return
    } catch (e) {
      // Rule errors (bad token, not pending, expired) are a failed link; other
      // domain errors keep their status; anything else propagates (500).
      if (!(e instanceof MarketingOpsError)) throw e
      if (e.status !== 400) {
        res.status(e.status).json({ code: e.code, message: e.message })
        return
      }
    }
  }
  const d = await checkLimit(consentConfirmFailIpLimiter, ipKey, logger)
  if (!d.allowed) {
    sendRateLimited(res, d.retryAfterSeconds)
    return
  }
  res.status(400).json(FAILED)
}
