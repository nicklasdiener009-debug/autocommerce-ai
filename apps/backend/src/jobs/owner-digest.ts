import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { containerMailer } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"
import { assembleDigest } from "../lib/owner-digest/assemble"
import { containerPorts } from "../lib/owner-digest/medusa"
import { DIGEST_ENV, DIGEST_TEMPLATE } from "../lib/owner-digest/types"

/**
 * Weekly owner business digest (AG-015-32). Off unless OWNER_DIGEST_SCHEDULE=on.
 * Sent to OWNER_DIGEST_EMAIL (else OWNER_ALERT_EMAIL) through the notification
 * module: in dev and test that is the mock outbox or the local mail catcher,
 * never a real relay. One mail per week (the week start is the idempotency key).
 */
export default async function ownerDigest(
  container: MedusaContainer,
  env: Record<string, string | undefined> = process.env
) {
  if (env[DIGEST_ENV] !== "on") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const to = env.OWNER_DIGEST_EMAIL || env.OWNER_ALERT_EMAIL
  if (!to) {
    logger.warn(formatLog("owner_digest", "no_recipient", {}))
    return
  }
  try {
    const now = new Date()
    const digest = await assembleDigest(containerPorts(container, now), now)
    await containerMailer(container)({
      to,
      template: DIGEST_TEMPLATE,
      data: digest as unknown as Record<string, unknown>,
      idempotency_key: `owner-digest:${digest.period.from}`,
    })
    logger.info(
      formatLog("owner_digest", "sent", { stores: digest.stores.length })
    )
  } catch (e) {
    logger.error(
      formatLog("owner_digest", "failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
}

export const config = {
  name: "ac-owner-digest",
  // Mondays 06:00 UTC: after the previous Amsterdam week has ended.
  schedule: "0 6 * * 1",
}
