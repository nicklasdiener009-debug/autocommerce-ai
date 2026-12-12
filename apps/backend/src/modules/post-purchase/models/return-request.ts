import { model } from "@medusajs/framework/utils"
import { RETURN_STATUSES } from "../../../lib/order-ops/states"
import { RETURN_REASON_CODES } from "../../../lib/post-purchase/returns"

/**
 * One return (commerce-operations.md 4.1 "Return", 4.8). The commercial
 * policy and its evaluation are stored as they were when the request was
 * made; legal rights are not decided by code (see lib/post-purchase/returns).
 */
const ReturnRequest = model
  .define("return_request", {
    id: model.id({ prefix: "pprtn" }).primaryKey(),
    store_id: model.text(),
    order_id: model.text(),
    market: model.text().nullable(),
    status: model.enum([...RETURN_STATUSES]).default("requested"),
    reason_code: model.enum([...RETURN_REASON_CODES]),
    /** [{order_line_id, quantity}] */
    lines: model.json(),
    policy: model.json(),
    policy_source: model.text(),
    evaluation: model.json(),
    supplier_return_required: model.boolean(),
    supplier_requirements: model.json(),
    supplier_return_ref: model.text().nullable(),
    refund_request_id: model.text().nullable(),
    idempotency_key: model.text(),
    requested_by_type: model.enum(["admin", "system", "agent"]),
    requested_by_id: model.text(),
    approval_id: model.text().nullable(),
    received_at: model.dateTime().nullable(),
    closed_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      name: "IDX_return_request_idempotency_key",
      on: ["idempotency_key"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    { on: ["store_id", "order_id", "status"] },
  ])

export default ReturnRequest
