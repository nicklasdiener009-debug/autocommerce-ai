import { model } from "@medusajs/framework/utils"

/**
 * Cross-process lease per sweep job, so two workers never run the same sweep
 * at once. Row-level safety (leases on order_ops and notices, skip-locked
 * sweeps in supplier_order) still holds without it.
 */
const OrderOpsJobLease = model.define("order_ops_job_lease", {
  id: model.text().primaryKey(),
  lease_owner: model.text().nullable(),
  lease_until: model.dateTime().nullable(),
})

export default OrderOpsJobLease
