import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import {
  runScheduledCycles,
  scheduleEnabled,
} from "../workflows/commerce-ceo/schedule"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Scheduled operating cycles (commerce-operations.md 6.8, AG-011-02). Off
 * unless COMMERCE_CEO_SCHEDULE=on; writes records only, sends nothing.
 */
export default async function commerceCeoCycles(container: MedusaContainer) {
  if (!scheduleEnabled()) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const r = await runScheduledCycles(container, new Date())
    if (r.failed.length) {
      logger.warn(
        formatLog("commerce_ceo", "cycles.partial", {
          ok: r.ok,
          failed: r.failed.length,
        })
      )
    }
  } catch (e) {
    await recordJobFailure(container, config.name)
    logger.error(
      formatLog("commerce_ceo", "cycles.failed", {
        error: e instanceof Error ? e.name : "unknown",
      })
    )
  }
}

export const config = {
  name: "ac-commerce-ceo-cycles",
  schedule: "*/30 * * * *",
}
