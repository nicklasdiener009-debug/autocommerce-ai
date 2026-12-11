import { model } from "@medusajs/framework/utils"
import { SUPPLIER_ORDER_STATUSES } from "../../../lib/order-ops/states"

/**
 * One order placed with one supplier for part of a customer order
 * (commerce-operations.md 4.4). Status changes only through the service,
 * each one stored as an append-only supplier_order_transition. Money is
 * integer minor units (integer column, at most 2^31-1). `connector_kind`
 * labels every record a simulation produced. `generation` lets an admin
 * create a fresh supplier order after a `not_received` rejection while
 * creation from routing stays idempotent per (order, supplier, generation).
 */
const SupplierOrder = model
  .define("supplier_order", {
    id: model.id({ prefix: "suord" }).primaryKey(),
    order_id: model.text(),
    store_id: model.text(),
    supplier_id: model.text(),
    generation: model.number().default(1),
    connector_id: model.text(),
    connector_kind: model.enum(["live", "simulation"]),
    status: model.enum([...SUPPLIER_ORDER_STATUSES]).default("draft"),
    idempotency_key: model.text(),
    external_order_ref: model.text().nullable(),
    currency: model.text(),
    destination_country: model.text(),
    expected_cost_minor: model.number(),
    confirmed_cost_minor: model.number().nullable(),
    /** Earliest time of the next submission attempt after a not_sent attempt. */
    next_attempt_at: model.dateTime().nullable(),
    /** Exception that could not be opened (no port bound or it failed): fail closed, kept for a sweep. */
    pending_exception: model.json().nullable(),
  })
  .indexes([
    { on: ["idempotency_key"], unique: true },
    { on: ["order_id", "supplier_id", "generation"], unique: true },
    { on: ["store_id", "status"] },
    { on: ["order_id"] },
  ])

export default SupplierOrder
