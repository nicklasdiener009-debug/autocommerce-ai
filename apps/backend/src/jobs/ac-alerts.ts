import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordJobFailure, runAlertPass } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"

/** Evaluates the alert rules (observability.md section 4). Never throws. */
export default async function acAlerts(container: MedusaContainer) {
  try {
    await runAlertPass(container)
  } catch (e) {
    container.resolve(ContainerRegistrationKeys.LOGGER).error(
      formatLog("alerts", "pass.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-alerts",
  schedule: "*/5 * * * *",
}
