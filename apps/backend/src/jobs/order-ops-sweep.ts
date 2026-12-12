import type { MedusaContainer } from "@medusajs/framework/types"
import { orderOpsSweepJob, scheduleEnabled } from "../workflows/order-ops/jobs"

/**
 * Order operations sweep (commerce-operations.md 2.4, AG-009-04): finds paid
 * orders whose event was lost, resumes stalled orders, recovers and sends
 * fulfilment notices. Bounded per run, one run at a time (job lease). Off unless
 * ORDER_OPS_SCHEDULE=on.
 */
export default async function orderOpsSweep(container: MedusaContainer) {
  if (!scheduleEnabled()) return
  await orderOpsSweepJob(container)
}

export const config = {
  name: "ac-order-ops-sweep",
  schedule: "* * * * *",
}
