import { model } from "@medusajs/framework/utils"

/** Append-only record of every governance answer for a submission attempt. */
const SupplierOrderAuthorization = model
  .define("supplier_order_authorization", {
    id: model.id({ prefix: "suauth" }).primaryKey(),
    supplier_order_id: model.text(),
    submission_id: model.text(),
    governance_key: model.text(),
    decision: model.enum(["allow", "require_approval", "deny"]),
    policy_version: model.text(),
    reasons: model.json(),
    approval_request_id: model.text().nullable(),
    at: model.dateTime(),
  })
  .indexes([
    { on: ["supplier_order_id"] },
    { on: ["submission_id"], unique: true },
  ])

export default SupplierOrderAuthorization
