import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../../../lib/log"
import { resolveGovernance } from "../../../../../lib/ops/governance-port"
import { checkLimit, sendRateLimited } from "../../../../../lib/rate-limit"
import {
  RECEIVED,
  privacyBody,
  privacyCooldownLimiter,
  selfServiceEmailLimiter,
} from "../../../../../lib/self-service"
import { ackTransportFromEnv } from "../../../../../lib/support-intake/ack"
import {
  EmailHashKeyMissing,
  emailHash,
} from "../../../../../lib/support-intake/email"
import { handleContact } from "../../../../../lib/support-intake/intake"
import { medusaOrderWithEmail } from "../../../../../lib/support-intake/requester"
import { mailOptionsFromEnv } from "../../../../../modules/notifications/providers/email/options"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../../modules/order-access/service"
import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"
import type PrivacyRequestModuleService from "../../../../../modules/privacy-request/service"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import type SupportModuleService from "../../../../../modules/support/service"
import { begin, parseBody } from "../shared"

/** Stored as the request text when the customer wrote none. */
export const DEFAULT_PRIVACY_TEXT = {
  access: "Privacy request (self-service): access to my personal data.",
  deletion: "Privacy request (self-service): deletion of my personal data.",
} as const

/**
 * POST /store/ac/self-service/privacy-request (commerce-operations.md 15).
 * The support intake as a privacy request: contact, case, privacy request,
 * the module's identity check and acknowledgement. Always 202 `received`;
 * a repeat within the cooldown creates nothing.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(privacyBody, req, res)
  if (!body) return

  let hash: string
  try {
    hash = emailHash(body.email)
  } catch (e) {
    if (e instanceof EmailHashKeyMissing) {
      ctx.logger.error(
        formatLog("self-service", "privacy.hash_key_missing", {})
      )
      res.status(503).json({
        code: "intake_unavailable",
        message: "privacy requests are not available",
      })
      return
    }
    throw e
  }
  const perAddress = await checkLimit(selfServiceEmailLimiter, hash, ctx.logger)
  if (!perAddress.allowed) {
    sendRateLimited(res, perAddress.retryAfterSeconds)
    return
  }
  // One request per address, kind and store per cooldown (IR-W2-54 L2): a
  // repeat gets the same answer and creates nothing.
  const fresh = await checkLimit(
    privacyCooldownLimiter,
    `${ctx.store}:${body.kind}:${hash}`,
    ctx.logger
  )
  if (!fresh.allowed) {
    ctx.logger.info(
      formatLog("self-service", "privacy.duplicate", { store_id: ctx.store })
    )
    res.status(202).json(RECEIVED)
    return
  }

  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any
  const mail = mailOptionsFromEnv()
  const result = await handleContact(
    {
      support: req.scope.resolve<SupportModuleService>(SUPPORT_MODULE),
      privacy: req.scope.resolve<PrivacyRequestModuleService>(
        PRIVACY_REQUEST_MODULE
      ),
      identity: {
        resolveAccess: (ref, token) => orderAccess.resolveAccess(ref, token),
        orderForCart: medusaOrderWithEmail(query),
      },
      governance: resolveGovernance(req.scope),
      transport: ackTransportFromEnv(),
      ackOptions: {
        envLabel: mail.envLabel,
        supportContact: mail.supportContact,
      },
      hashEmail: emailHash,
    },
    ctx.store,
    {
      topic: "privacy_request",
      privacy_kind: body.kind,
      email: body.email.toLowerCase(),
      language: body.language,
      market: body.market,
      message: body.message || DEFAULT_PRIVACY_TEXT[body.kind],
      order_ref: body.order_ref,
      token: body.token,
    }
  )
  ctx.logger.info(
    formatLog("self-service", "privacy.received", {
      store_id: ctx.store,
      case_id: result.case_id,
      privacy_request_id: result.request_id ?? "none",
      identity: result.identity,
      ack: result.ack.reason,
    })
  )
  res.status(202).json(RECEIVED)
}
