import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { runDueDispatches } from "../modules/notifications/dispatch"
import { dispatchDeps } from "../modules/notifications/container"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Retries due notification dispatches with backoff and picks up rows whose
 * sender crashed (docs/architecture/order-notifications.md section 4).
 * Runs in the worker process.
 */
export default async function notificationRetries(container: MedusaContainer) {
  try {
    await runDueDispatches(dispatchDeps(container))
  } catch (e) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(
        `job.failed ${config.name} ${(e as { code?: string })?.code ?? "unknown"}`
      )
    await recordJobFailure(container, config.name)
    throw e
  }
}

export const config = {
  name: "ac-notification-retries",
  schedule: "* * * * *",
}
