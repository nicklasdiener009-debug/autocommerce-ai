import { model } from "@medusajs/framework/utils"
import { REFUND_STATUSES } from "../../../lib/order-ops/states"
import { REFUND_REASON_CODES } from "../../../lib/post-purchase/refunds"

/**
 * One customer refund request (commerce-operations.md 4.1 "Refund", 4.8).
 * Medusa stays the truth for captured money; this row is the governed
 * request and its submission to Stripe TEST. Written only through the
 * post_purchase service (raw SQL in transactions); the generated writers
 * are disabled.
 */
const RefundRequest = model
  .define("refund_request", {
    id: model.id({ prefix: "pprfd" }).primaryKey(),
    store_id: model.text(),
    order_id: model.text(),
    return_request_id: model.text().nullable(),
    payment_id: model.text(),
    provider_id: model.text(),
    /** Stripe PaymentIntent id of the payment, when the provider is Stripe. */
    provider_payment_ref: model.text().nullable(),
    currency: model.text(),
    /** Integer minor units (max 2^31 - 1). */
    amount_minor: model.number(),
    reason_code: model.enum([...REFUND_REASON_CODES]),
    status: model.enum([...REFUND_STATUSES]).default("requested"),
    /** "<store_id>:<client key>", unique: a repeat returns the first request. */
    idempotency_key: model.text(),
    request_hash: model.text(),
    requested_by_type: model.enum(["admin", "system", "agent"]),
    requested_by_id: model.text(),
    /** Submission attempts so far; each has its own provider and governance key. */
    attempt: model.number().default(0),
    attempt_state: model
      .enum(["sent", "pending", "uncertain", "succeeded", "failed", "mismatch"])
      .nullable(),
    outcome_code: model.text().nullable(),
    governance_key: model.text().nullable(),
    /** Governance authorize calls so far (SEC-0915-57): one key per call. */
    governance_seq: model.number().default(0),
    policy_version: model.text().nullable(),
    approval_request_id: model.text().nullable(),
    approval_id: model.text().nullable(),
    provider_refund_id: model.text().nullable(),
    provider_status: model.text().nullable(),
    sent_at: model.dateTime().nullable(),
    succeeded_at: model.dateTime().nullable(),
    ledger_entry_id: model.text().nullable(),
    /** Set once governance received the final outcome of the current attempt. */
    governance_confirmed_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      name: "IDX_refund_request_idempotency_key",
      on: ["idempotency_key"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    { on: ["store_id", "order_id", "status"] },
  ])

export default RefundRequest
