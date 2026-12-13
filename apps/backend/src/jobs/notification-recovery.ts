import type { MedusaContainer } from "@medusajs/framework/types"
import { recordJobFailure } from "../lib/alerts/medusa"
import {
  recoverMissedConfirmations,
  recoveryDeps,
} from "../modules/notifications/recovery"

/**
 * Writes the order confirmation dispatch row for paid orders whose
 * `order.placed` event was lost (B140-05 G2); ac-notification-retries then
 * sends it. Runs in the worker process.
 */
export default async function notificationRecovery(container: MedusaContainer) {
  try {
    await recoverMissedConfirmations(recoveryDeps(container))
  } catch {
    // recoveryDeps could not resolve its services.
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-notification-recovery",
  schedule: "*/10 * * * *",
}
