import type { MedusaContainer } from "@medusajs/framework/types"
import { runDueDispatches } from "../modules/notifications/dispatch"
import { dispatchDeps } from "../modules/notifications/container"

/**
 * Retries due notification dispatches with backoff and picks up rows whose
 * sender crashed (docs/architecture/order-notifications.md section 4).
 * Runs in the worker process.
 */
export default async function notificationRetries(container: MedusaContainer) {
  await runDueDispatches(dispatchDeps(container))
}

export const config = {
  name: "ac-notification-retries",
  schedule: "* * * * *",
}
