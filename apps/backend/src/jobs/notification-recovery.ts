import type { MedusaContainer } from "@medusajs/framework/types"
import { recordJobFailure } from "../lib/alerts/medusa"
import {
  recoverMissedMails,
  recoveryDeps,
} from "../modules/notifications/recovery"

/**
 * Writes the missing customer mail dispatch rows (order confirmation,
 * shipped, cancelled, refund, return, privacy) for state whose event or emit
 * was lost (B140-05 G2, B140-05b G4/G5); ac-notification-retries then sends
 * them. Runs in the worker process.
 */
export default async function notificationRecovery(container: MedusaContainer) {
  try {
    await recoverMissedMails(recoveryDeps(container))
  } catch {
    // recoveryDeps could not resolve its services.
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-notification-recovery",
  schedule: "*/10 * * * *",
}
