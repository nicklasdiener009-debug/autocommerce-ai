import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { runStripeSync } from "../lib/analytics/stripe"
import { recordJobFailure } from "../lib/alerts/medusa"

/**
 * Daily read of payment fees and refunds from Stripe (AG-008-04, D-033 (8)).
 * Read-only and TEST mode only; without STRIPE_TEST_SECRET_KEY it logs
 * `missing_key` and writes nothing. `runStripeSync` never throws.
 */
export default async function measurementStripeSync(
  container: MedusaContainer
) {
  try {
    await runStripeSync(container)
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
  name: "ac-measurement-stripe-sync",
  // 03:30 UTC: after the Amsterdam day has ended in both summer and winter.
  schedule: "30 3 * * *",
}
