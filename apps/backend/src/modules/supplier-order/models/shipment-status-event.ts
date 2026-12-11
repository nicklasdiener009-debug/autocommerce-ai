import { model } from "@medusajs/framework/utils"
import { SHIPMENT_STATUSES } from "../../../lib/order-ops/states"

/**
 * Append-only shipment status evidence. `applied` says whether it changed
 * the shipment's status (a late or out-of-order update is kept as evidence
 * without moving the status). A repeat of the same update is stored once.
 */
const ShipmentStatusEvent = model
  .define("shipment_status_event", {
    id: model.id({ prefix: "shpev" }).primaryKey(),
    shipment_id: model.text(),
    status: model.enum([...SHIPMENT_STATUSES]),
    source: model.enum(["supplier", "carrier", "admin"]),
    observed_at: model.dateTime(),
    raw_code: model.text().nullable(),
    applied: model.boolean(),
    /** Who recorded the status (audit); null on rows from before AG-009-01b = system. */
    actor_type: model.enum(["admin", "system", "agent"]).nullable(),
    actor_id: model.text().nullable(),
  })
  .indexes([
    { on: ["shipment_id", "status", "source", "observed_at"], unique: true },
  ])

export default ShipmentStatusEvent
