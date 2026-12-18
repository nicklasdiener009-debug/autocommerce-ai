import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../../../lib/log"
import {
  emailEventsSecret,
  parseEmailEvents,
  verifyEmailEvents,
} from "../../../lib/email/bounce-events"
import { consentHashKey, subjectKey } from "../../../lib/marketing-ops/consent"
import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"
import type MarketingOpsModuleService from "../../../modules/marketing-ops/service"

export const EMAIL_EVENTS_PATH = "/hooks/email-events"

/**
 * POST /hooks/email-events: bounce and complaint events from the mail
 * provider (B115-01). Signature first (503 when no secret is configured, 401
 * on a bad signature), then each hard bounce or complaint suppresses the
 * address in its store. Suppression stops marketing mail (consent checks it
 * before every send) and, for a hard bounce, also customer order mail
 * (dispatch). Idempotent: the first reason stays, so provider retries are
 * safe; any failure answers 500 so the provider retries. The audit line
 * carries the pseudonymous subject key, never the address.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
    warn(m: string): void
    error(m: string): void
  }
  const secret = emailEventsSecret()
  if (!secret) {
    logger.error(formatLog("email-events", "secret_missing", {}))
    res.status(503).json({ code: "not_configured" })
    return
  }
  const raw = (req as { rawBody?: Buffer | string }).rawBody
  const rawBody =
    typeof raw === "string" ? raw : raw ? raw.toString("utf8") : null
  if (
    rawBody === null ||
    !verifyEmailEvents(secret, req.headers["x-ac-signature"], rawBody)
  ) {
    logger.warn(formatLog("email-events", "bad_signature", {}))
    res.status(401).json({ code: "bad_signature" })
    return
  }
  const parsed = parseEmailEvents(req.body)
  if (!parsed.ok) {
    res.status(400).json({ code: parsed.code })
    return
  }
  const key = consentHashKey()
  if (!key) {
    logger.error(formatLog("email-events", "hash_key_missing", {}))
    res.status(503).json({ code: "not_configured" })
    return
  }
  try {
    const ops = req.scope.resolve(
      MARKETING_OPS_MODULE
    ) as MarketingOpsModuleService
    let created = 0
    let invalid = 0
    for (const e of parsed.events) {
      let subject: string
      try {
        subject = subjectKey(e.store_id, e.address, key)
      } catch {
        invalid++
        continue
      }
      const r = await ops.suppress(e.store_id, subject, e.reason, {
        type: "system",
        id: "email-events",
      })
      if (r.created) created++
      logger.info(
        formatLog("email-events", "suppressed", {
          store_id: e.store_id,
          subject_key: subject,
          reason: e.reason,
          created: r.created,
        })
      )
    }
    res.status(200).json({
      suppressed: created,
      already: parsed.events.length - invalid - created,
      invalid,
      ignored: parsed.ignored,
    })
  } catch {
    logger.error(formatLog("email-events", "write_failed", {}))
    res.status(500).json({ code: "write_failed" })
  }
}
