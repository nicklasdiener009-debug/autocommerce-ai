import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { containerMailer, recordJobFailure } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"
import { assembleDigest } from "../lib/owner-digest/assemble"
import { containerPorts } from "../lib/owner-digest/medusa"
import { DIGEST_ENV, DIGEST_TEMPLATE } from "../lib/owner-digest/types"

/**
 * Weekly owner business digest (AG-015-32). Off unless OWNER_DIGEST_SCHEDULE=on.
 * Sent to OWNER_DIGEST_EMAIL (else OWNER_ALERT_EMAIL) through the notification
 * module: in dev and test that is the mock outbox or the local mail catcher,
 * never a real relay. Language: OWNER_DIGEST_LANGUAGE=nl, default en. One mail per week (the week start is the idempotency key).
 */
const SINGLE_ADDRESS = /^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]+$/

export default async function ownerDigest(
  container: MedusaContainer,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date()
) {
  if (env[DIGEST_ENV] !== "on") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const to = env.OWNER_DIGEST_EMAIL || env.OWNER_ALERT_EMAIL
  if (!to) {
    // Switched on without an address is a misconfiguration: alert on it.
    logger.warn(formatLog("owner_digest", "no_recipient", {}))
    await recordJobFailure(container, config.name)
    return
  }
  // B151-03: exactly one plain address; a list, a display name or a typo is a
  // misconfiguration (alert on it, never log the value).
  if (!SINGLE_ADDRESS.test(to)) {
    logger.warn(formatLog("owner_digest", "invalid_recipient", {}))
    await recordJobFailure(container, config.name)
    return
  }
  // B148-04: text language of the mail, nl or en (default en).
  const language = env.OWNER_DIGEST_LANGUAGE === "nl" ? "nl" : "en"
  try {
    const digest = await assembleDigest(containerPorts(container, now), now)
    // One send per week even with two workers: the lock serialises them and
    // the second finds the notification record with the same idempotency key
    // (Medusa's own check is not race-free, hence the lock).
    const locking = container.resolve(Modules.LOCKING)
    await locking.execute(
      `owner-digest:${digest.period.from}`,
      async () => {
        await containerMailer(container)({
          to,
          template: DIGEST_TEMPLATE,
          data: { ...digest, language } as unknown as Record<string, unknown>,
          idempotency_key: `owner-digest:${digest.period.from}`,
        })
      },
      { timeout: 30 }
    )
    logger.info(
      formatLog("owner_digest", "sent", { stores: digest.stores.length })
    )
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
  // Mondays 06:00 UTC: after the previous Europe/Amsterdam Monday to Sunday week has ended.
  schedule: "0 6 * * 1",
}
