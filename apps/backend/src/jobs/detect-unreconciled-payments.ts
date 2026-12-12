import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { detectUnreconciledPayments } from "../modules/notifications/detection"
import { recordJobFailure } from "../lib/alerts/medusa"
import { formatLog } from "../lib/log"

/**
 * Detection only (docs/architecture/order-notifications.md section 2): finds
 * Stripe captures with no order after PAYMENT_UNRECONCILED_MINUTES and
 * alerts the operator once per payment session. Never completes a cart or
 * changes payment state.
 */
export default async function detectUnreconciled(container: MedusaContainer) {
  try {
    await detectUnreconciledPayments(container)
  } catch (e) {
    container.resolve(ContainerRegistrationKeys.LOGGER).error(
      formatLog("notifications", "detection.failed", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
    await recordJobFailure(container, config.name)
  }
}

export const config = {
  name: "ac-detect-unreconciled-payments",
  schedule: "*/5 * * * *",
}
