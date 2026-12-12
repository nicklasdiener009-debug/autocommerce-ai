import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import { runPricingAlerts } from "../workflows/pricing/alerts"

/**
 * Pricing alerts (commerce-operations.md 7.3): margin under the rule
 * minimum, missing or stale cost data, stale exchange rate. Writes alerts and
 * exceptions only; never changes a price.
 */
export default async function pricingAlerts(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const r = await runPricingAlerts(container)
    logger.info(formatLog("pricing", "alerts.run", r))
  } catch (e) {
    logger.error(
      formatLog("pricing", "alerts.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
  }
}

export const config = {
  name: "ac-pricing-alerts",
  schedule: "17 * * * *",
}
