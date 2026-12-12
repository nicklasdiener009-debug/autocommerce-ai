import type { MedusaContainer } from "@medusajs/framework/types"
import { supplierOrderSweepJob } from "../workflows/order-ops/jobs"

/**
 * Supplier-order sweep (commerce-operations.md 4.4): expired submissions to
 * uncertain (never re-sent) and retries of exceptions that could not be
 * opened. Bounded per run, one run at a time (job lease).
 */
export default async function supplierOrderSweep(container: MedusaContainer) {
  await supplierOrderSweepJob(container)
}

export const config = {
  name: "ac-supplier-order-sweep",
  schedule: "* * * * *",
}
