import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { containerMailer, recordJobFailure } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"
import { assembleDigest, lastWeek } from "../lib/owner-digest/assemble"
import { containerPorts } from "../lib/owner-digest/medusa"
import { DIGEST_ENV, DIGEST_TEMPLATE } from "../lib/owner-digest/types"

/**
 * Weekly owner business digest (AG-015-32). Off unless OWNER_DIGEST_SCHEDULE=on.
 * Sent to OWNER_DIGEST_EMAIL (else OWNER_ALERT_EMAIL) through the notification
 * module: in dev and test that is the mock outbox or the local mail catcher,
 * never a real relay. One mail per week (the week start is the idempotency key).
 *
 * Delivery (B140-05 G3): the job runs hourly; the first send is Monday 06:00
 * UTC and later runs retry a week that is not sent yet. Medusa's notification
 * record for the week key decides: `success` = done; `failure` or none = send
 * (Medusa resends a failed key); `pending` = a send in flight, or, after
 * PENDING_STALE_MS, a sender that crashed mid-send: its outcome is unknown, so
 * it is never sent again and an alert-visible job failure is recorded.
 */
export const PENDING_STALE_MS = 15 * 60 * 1000

type DigestRecord = "sent" | "none" | "in_flight" | "uncertain"

async function recordOf(
  container: MedusaContainer,
  key: string,
  now: Date
): Promise<DigestRecord> {
  // Medusa filters notifications by idempotency_key at runtime (its own
  // duplicate check does); the typed filter omits it, as in order-ops deps.
  const notifications = container.resolve(Modules.NOTIFICATION) as unknown as {
    listNotifications(
      f: Record<string, unknown>,
      c?: Record<string, unknown>
    ): Promise<{ status?: string; created_at?: Date | string }[]>
  }
  const rows = await notifications.listNotifications(
    { idempotency_key: key },
    { select: ["status", "created_at"], take: 1 }
  )
  const r = rows[0]
  if (!r || r.status === "failure") return "none"
  if (r.status === "success") return "sent"
  const age = now.getTime() - new Date(r.created_at ?? 0).getTime()
  return age >= PENDING_STALE_MS ? "uncertain" : "in_flight"
}
export default async function ownerDigest(
  container: MedusaContainer,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date()
) {
  if (env[DIGEST_ENV] !== "on") return
  // The first send of the week stays Monday 06:00 UTC.
  if (now.getUTCDay() === 1 && now.getUTCHours() < 6) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const to = env.OWNER_DIGEST_EMAIL || env.OWNER_ALERT_EMAIL
  if (!to) {
    // Switched on without an address is a misconfiguration: alert on it.
    logger.warn(formatLog("owner_digest", "no_recipient", {}))
    await recordJobFailure(container, config.name)
    return
  }
  const key = `owner-digest:${lastWeek(now).from}`
  try {
    // One send per week even with two workers: the lock serialises them and
    // the second finds the notification record with the same idempotency key
    // (Medusa's own check is not race-free, hence the lock).
    const locking = container.resolve(Modules.LOCKING)
    const outcome = await locking.execute(
      key,
      async () => {
        const rec = await recordOf(container, key, now)
        if (rec !== "none") return rec
        const digest = await assembleDigest(containerPorts(container, now), now)
        await containerMailer(container)({
          to,
          template: DIGEST_TEMPLATE,
          data: digest as unknown as Record<string, unknown>,
          idempotency_key: key,
        })
        logger.info(
          formatLog("owner_digest", "sent", { stores: digest.stores.length })
        )
        return "sent_now" as const
      },
      { timeout: 30 }
    )
    if (outcome === "uncertain") {
      logger.error(formatLog("owner_digest", "owner_digest.uncertain", {}))
      await recordJobFailure(container, config.name)
    }
  } catch (e) {
    await recordJobFailure(container, config.name)
    logger.error(
      formatLog("owner_digest", "failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
}

export const config = {
  name: "ac-owner-digest",
  // Hourly: first send Mondays 06:00 UTC (after the previous Europe/Amsterdam
  // Monday to Sunday week has ended), later runs retry an unsent week.
  schedule: "0 * * * *",
}
