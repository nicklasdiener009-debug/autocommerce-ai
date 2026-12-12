import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../../../lib/log"
import { resolveGovernance } from "../../../../../lib/ops/governance-port"
import {
  checkLimit,
  clientIpKey,
  sendRateLimited,
} from "../../../../../lib/rate-limit"
import { ackTransportFromEnv } from "../../../../../lib/support-intake/ack"
import {
  EmailHashKeyMissing,
  emailHash,
} from "../../../../../lib/support-intake/email"
import { handleContact } from "../../../../../lib/support-intake/intake"
import {
  contactEmailLimiter,
  contactIpLimiter,
  contactStoreLimiter,
} from "../../../../../lib/support-intake/limits"
import {
  contactBody,
  honeypotFilled,
} from "../../../../../lib/support-intake/schema"
import { medusaOrderWithEmail } from "../../../../../lib/support-intake/requester"
import { mailOptionsFromEnv } from "../../../../../modules/notifications/providers/email/options"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../../modules/order-access/service"
import { PRIVACY_REQUEST_MODULE } from "../../../../../modules/privacy-request"
import type PrivacyRequestModuleService from "../../../../../modules/privacy-request/service"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import type SupportModuleService from "../../../../../modules/support/service"
import { RECEIVED, keyStore } from "../shared"

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

/**
 * POST /store/ac/support/contact (AG-010-02). No account needed (D-016).
 *
 * - The publishable key decides the store; a key with no or several sales
 *   channels gets 400.
 * - Every call counts against the per-IP limit before anything else; valid
 *   bodies also count against the per-address-hash limit and the per-store
 *   ceiling (all fail closed).
 * - A filled honeypot gets the normal answer and creates nothing.
 * - The answer is always 202 `{status: "received"}`: it never says whether
 *   an order, a token or an address exists, nor whether the
 *   acknowledgement went out.
 * - Logs carry ids and codes only, never the address, token or message.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)

  const ip = await checkLimit(contactIpLimiter, clientIpKey(req), logger)
  if (!ip.allowed) {
    sendRateLimited(res, ip.retryAfterSeconds)
    return
  }

  const store = keyStore(req)
  if (!store) {
    res.status(400).json({
      code: "store_scope_required",
      message: "the publishable key must belong to exactly one store",
    })
    return
  }

  if (honeypotFilled(req.body)) {
    logger.info(
      formatLog("support-intake", "contact.honeypot", { store_id: store })
    )
    res.status(202).json(RECEIVED)
    return
  }

  const parsed = contactBody.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({
      code: "invalid_request",
      message: parsed.error.issues
        .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
        .join("; ")
        .slice(0, 500),
    })
    return
  }
  const body = parsed.data

  let hash: string
  try {
    hash = emailHash(body.email)
  } catch (e) {
    if (e instanceof EmailHashKeyMissing) {
      logger.error(formatLog("support-intake", "contact.hash_key_missing", {}))
      res.status(503).json({
        code: "intake_unavailable",
        message: "the contact form is not available",
      })
      return
    }
    throw e
  }
  const perAddress = await checkLimit(contactEmailLimiter, hash, logger)
  if (!perAddress.allowed) {
    sendRateLimited(res, perAddress.retryAfterSeconds)
    return
  }
  const perStore = await checkLimit(contactStoreLimiter, store, logger)
  if (!perStore.allowed) {
    sendRateLimited(res, perStore.retryAfterSeconds)
    return
  }

  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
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
      // Hashes the order address too (HIGH-1), so never a constant.
      hashEmail: emailHash,
    },
    store,
    body
  )
  logger.info(
    formatLog("support-intake", "contact.received", {
      store_id: store,
      case_id: result.case_id,
      privacy_request_id: result.request_id ?? "none",
      identity: result.identity,
      ack: result.ack.reason,
    })
  )
  res.status(202).json(RECEIVED)
}
