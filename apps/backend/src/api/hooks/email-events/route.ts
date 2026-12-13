import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createHash } from "node:crypto"
import { formatLog } from "../../../lib/log"
import { clientIpKey, envInt, rateLimit } from "../../../lib/rate-limit"
import {
  EMAIL_EVENTS_TOLERANCE_SECONDS,
  emailEventsSecret,
  parseEmailEvents,
  verifyEmailEvents,
} from "../../../lib/email/bounce-events"
import { consentHashKey, subjectKey } from "../../../lib/marketing-ops/consent"
import { MARKETING_OPS_MODULE } from "../../../modules/marketing-ops"
import type MarketingOpsModuleService from "../../../modules/marketing-ops/service"
import { STORE_LAUNCH_MODULE } from "../../../modules/store-launch/setup"
import { StoreLaunchError } from "../../../modules/store-launch/errors"

export const EMAIL_EVENTS_PATH = "/hooks/email-events"

/**
 * B132-08 (IR-W2-102 L3): the route is unauthenticated until the HMAC check,
 * so it is rate limited per IP before any work. Fail open: a Redis outage must
 * not turn provider deliveries into 429s (the signature still gates writes).
 */
export const emailEventsRateLimit = rateLimit({
  name: "email_events_ip",
  limit: () => envInt("EMAIL_EVENTS_RATE_LIMIT", 120),
  failMode: "open",
  key: (req) => clientIpKey(req),
})

/**
 * B132-08 (IR-W2-102 L1): replay guard. A signature header that was already
 * answered 200 inside the tolerance window is not processed again (stops a
 * replay re-suppressing an address right after an admin lifted it). Stored
 * as sha256(header), in memory, only after success, so a provider retry of a
 * failed (500) delivery still goes through. Per instance: a replay on another
 * instance is still idempotent, which is the pre-existing behaviour.
 */
const REPLAY_MAX = 10_000
const seen = new Map<string, number>()

function replayKey(header: unknown): string | null {
  return typeof header === "string"
    ? createHash("sha256").update(header).digest("hex")
    : null
}

function isReplay(key: string | null, nowMs: number): boolean {
  if (!key) return false
  const until = seen.get(key)
  return until !== undefined && until > nowMs
}

function remember(key: string | null, nowMs: number): void {
  if (!key) return
  for (const [k, until] of seen) {
    if (until <= nowMs || seen.size >= REPLAY_MAX) seen.delete(k)
    else break
  }
  // Twice the tolerance covers a timestamp up to 300 s in the future.
  seen.set(key, nowMs + 2 * EMAIL_EVENTS_TOLERANCE_SECONDS * 1000)
}

/** Test hook: forget remembered signatures. */
export function resetEmailEventsReplayCache(): void {
  seen.clear()
}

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
  const now = Date.now()
  const replay = replayKey(req.headers["x-ac-signature"])
  if (isReplay(replay, now)) {
    logger.warn(formatLog("email-events", "replay_ignored", {}))
    res.status(200).json({ replay: true })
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
    // B132-08 (IR-W2-102 L2): the one platform secret may only suppress
    // addresses for stores that exist; unknown store ids are counted, not
    // written. Without the store module nothing can be checked: 503, retry.
    const stores = req.scope.resolve(STORE_LAUNCH_MODULE, {
      allowUnregistered: true,
    } as never) as
      { getStore?(id: string): Promise<{ id: string }> } | undefined
    if (!stores || typeof stores.getStore !== "function") {
      logger.error(formatLog("email-events", "store_module_missing", {}))
      res.status(503).json({ code: "not_configured" })
      return
    }
    const known = new Map<string, boolean>()
    let created = 0
    let invalid = 0
    let unknownStore = 0
    for (const e of parsed.events) {
      let exists = known.get(e.store_id)
      if (exists === undefined) {
        exists = await stores.getStore(e.store_id).then(
          () => true,
          (err: unknown) => {
            if (err instanceof StoreLaunchError && err.status === 404) {
              return false
            }
            throw err
          }
        )
        known.set(e.store_id, exists)
      }
      if (!exists) {
        unknownStore++
        logger.warn(
          formatLog("email-events", "unknown_store", { store_id: e.store_id })
        )
        continue
      }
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
      already: parsed.events.length - invalid - unknownStore - created,
      invalid,
      unknown_store: unknownStore,
      ignored: parsed.ignored,
    })
    remember(replay, now)
  } catch {
    logger.error(formatLog("email-events", "write_failed", {}))
    res.status(500).json({ code: "write_failed" })
  }
}
