import type { MedusaContainer } from "@medusajs/framework/types"
import { reconcileRefundsSweep } from "../workflows/post-purchase/flows"

/**
 * Refund reconcile sweep (commerce-operations.md 4.8, AG-009-03): looks up
 * `submitted` refunds at the provider and repeats lost governance confirms and
 * ledger entries. Off unless `POST_PURCHASE_SCHEDULE=on`. Never re-sends.
 */
export default async function refundReconcileSweep(container: MedusaContainer) {
  await reconcileRefundsSweep(container)
}

export const config = {
  name: "ac-refund-reconcile-sweep",
  schedule: "*/5 * * * *",
}
