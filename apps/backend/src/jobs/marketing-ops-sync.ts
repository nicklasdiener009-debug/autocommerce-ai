import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../lib/log"
import { sweepCampaigns } from "../workflows/marketing-ops/flows"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Marketing sweep (brief AG-013-02): for every campaign that may spend,
 * checks provider drift, confirms budget versions whose delayed spend is
 * final and records provider conversions. Simulation only (mock adapters).
 * Logs counts, never personal data.
 */
export default async function marketingOpsSync(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const reports = await sweepCampaigns(container)
    logger.info(
      formatLog("marketing_ops", "sync.done", {
        campaigns: reports.length,
        findings: reports.reduce((n, r) => n + r.findings.length, 0),
      })
    )
  } catch (e) {
    logger.error(
      formatLog("marketing_ops", "sync.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-marketing-ops-sync",
  schedule: "17 * * * *",
}
