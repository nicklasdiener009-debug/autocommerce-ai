import type { MedusaContainer } from "@medusajs/framework/types"
import { reconcileRefundsSweep } from "../workflows/post-purchase/flows"

/**
 * Refund reconcile sweep (commerce-operations.md 4.8, AG-009-03): looks up
 * `submitted` refunds at the provider and repeats lost governance confirms and
 * ledger entries. Off unless `POST_PURCHASE_SCHEDULE=on`. Never re-sends.
 *
 * No job lease (IR-W2-20 L4): overlapping runs or several instances may
 * reconcile the same refund twice. That is safe because lookup, governance
 * confirm and the ledger entry are all idempotent. Add a lease before this
 * job does anything beyond lookups.
 */
export default async function refundReconcileSweep(container: MedusaContainer) {
  await reconcileRefundsSweep(container)
}

export const config = {
  name: "ac-refund-reconcile-sweep",
  schedule: "*/5 * * * *",
}
