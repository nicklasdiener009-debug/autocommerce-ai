import { model } from "@medusajs/framework/utils"

export const NOTICE_KINDS = [
  "shipped",
  "partially_shipped",
  "delayed",
  "delivered",
] as const

export const NOTICE_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
  "uncertain",
  "denied",
  "awaiting_approval",
  "skipped",
] as const

/**
 * One customer fulfilment notice (commerce-operations.md 4.8). `dedupe_key`
 * (order and event) is unique, so a notice exists at most once. The send is
 * claimed (`sending`, committed) before the provider call; a `sending` row
 * whose lease expired is never sent again blindly: the sweep reads Medusa's
 * notification record and marks it sent, retries only an explicit provider
 * failure, and otherwise marks it `uncertain`. Holds no personal data: the
 * recipient is read from Medusa at send time.
 */
const OrderOpsNotice = model
  .define("order_ops_notice", {
    id: model.id({ prefix: "ordntc" }).primaryKey(),
    order_id: model.text(),
    store_id: model.text(),
    kind: model.enum([...NOTICE_KINDS]),
    /** Shipment id for per-parcel notices, else the order id. */
    subject_ref: model.text(),
    dedupe_key: model.text(),
    status: model.enum([...NOTICE_STATUSES]).default("pending"),
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime().nullable(),
    lease_until: model.dateTime().nullable(),
    governance_key: model.text().nullable(),
    approval_request_id: model.text().nullable(),
    effect_mode: model.text().nullable(),
    last_reason: model.text().nullable(),
    sent_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["dedupe_key"], unique: true },
    { on: ["status", "next_attempt_at"] },
    { on: ["order_id"] },
  ])

export default OrderOpsNotice
