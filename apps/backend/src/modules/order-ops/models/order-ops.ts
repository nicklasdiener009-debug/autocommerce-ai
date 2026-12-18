import { model } from "@medusajs/framework/utils"
import { ORDER_OPS_STATUSES } from "../../../lib/order-ops/states"

/**
 * Operations state of one Medusa order (commerce-operations.md 4.1, "Order
 * operations"). Mirrors, never replaces, Medusa's order: Medusa wins on
 * conflict. `recorded_status` is the state recorded when a resumable side
 * state (blocked_by_policy, cancellation_requested, manual_intervention) was
 * entered. The lease (`lease_owner`, `lease_until`) lets exactly one worker
 * advance the order at a time; a crashed worker's lease simply expires.
 */
const OrderOps = model
  .define("order_ops", {
    id: model.id({ prefix: "ordops" }).primaryKey(),
    order_id: model.text(),
    store_id: model.text(),
    status: model.enum([...ORDER_OPS_STATUSES]).default("received"),
    recorded_status: model.text().nullable(),
    /** Attempts of the step of the current status (reset on every transition). */
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime().nullable(),
    lease_owner: model.text().nullable(),
    lease_until: model.dateTime().nullable(),
    /**
     * Set by an event's wake-up, cleared when a worker takes the lease: a
     * release that finds it set keeps the order due now (B115-03).
     */
    wake_requested_at: model.dateTime().nullable(),
    /** Short reason code of the last wait or refusal. */
    last_reason: model.text().nullable(),
    status_changed_at: model.dateTime(),
  })
  .indexes([
    { on: ["order_id"], unique: true, where: "deleted_at IS NULL" },
    { on: ["store_id", "status"], where: "deleted_at IS NULL" },
    { on: ["status", "next_attempt_at"], where: "deleted_at IS NULL" },
    // AG-015-27: admin list, newest first.
    { on: ["store_id", "created_at"], where: "deleted_at IS NULL" },
  ])

export default OrderOps
