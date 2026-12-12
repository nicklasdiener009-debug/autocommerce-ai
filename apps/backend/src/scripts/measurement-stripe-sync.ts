import type { ExecArgs } from "@medusajs/framework/types"
import { runStripeSync } from "../lib/analytics/stripe"

/**
 * Manual Stripe measurement sync (AG-008-04):
 * `medusa exec ./src/scripts/measurement-stripe-sync.ts`. Same run as the
 * daily job; read-only, TEST mode only, logs codes and counts only.
 */
export default async function measurementStripeSyncScript({
  container,
}: ExecArgs) {
  await runStripeSync(container)
}
