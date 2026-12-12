import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import {
  runScheduledReports,
  scheduleEnabled,
} from "../workflows/commerce-ceo/schedule"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Daily (and on Mondays weekly) commerce CEO reports (6.8, AG-011-02). Off
 * unless COMMERCE_CEO_SCHEDULE=on. Writes report records only; no message,
 * e-mail or notification is sent.
 */
export default async function commerceCeoReports(container: MedusaContainer) {
  if (!scheduleEnabled()) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const r = await runScheduledReports(container, new Date())
    if (r.failed.length) {
      logger.warn(
        formatLog("commerce_ceo", "reports.partial", {
          ok: r.ok,
          failed: r.failed.length,
        })
      )
    }
  } catch (e) {
    await recordJobFailure(container, config.name)
    logger.error(
      formatLog("commerce_ceo", "reports.failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
}

export const config = {
  name: "ac-commerce-ceo-reports",
  schedule: "15 0 * * *",
}
