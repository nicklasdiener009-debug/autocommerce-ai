import { model } from "@medusajs/framework/utils"
import { SHIPMENT_STATUSES } from "../../../lib/order-ops/states"

/**
 * One parcel of a supplier order (commerce-operations.md 4.5). Tracking data
 * is stored only as received; a tracking URL only when it passed the carrier
 * allow-list (otherwise `tracking_url_rejected` holds the reason). `status`
 * is the current value; every update is kept in shipment_status_event.
 */
const Shipment = model
  .define("shipment", {
    id: model.id({ prefix: "shpm" }).primaryKey(),
    supplier_order_id: model.text(),
    order_id: model.text(),
    store_id: model.text(),
    connector_kind: model.enum(["live", "simulation"]),
    external_shipment_ref: model.text().nullable(),
    carrier_code: model.text().nullable(),
    tracking_number: model.text().nullable(),
    tracking_url: model.text().nullable(),
    tracking_url_rejected: model.text().nullable(),
    status: model.enum([...SHIPMENT_STATUSES]).default("pending"),
    source: model.enum(["supplier", "carrier", "admin"]),
    estimated_delivery: model.dateTime().nullable(),
    estimated_delivery_source: model.text().nullable(),
    delivered_at: model.dateTime().nullable(),
    /** Who recorded the parcel (audit); null on rows from before AG-009-01b = system. */
    actor_type: model.enum(["admin", "system", "agent"]).nullable(),
    actor_id: model.text().nullable(),
    /** Hash of an admin entry's payload; the same key with another payload is refused. */
    request_hash: model.text().nullable(),
  })
  .indexes([
    {
      on: ["supplier_order_id", "external_shipment_ref"],
      unique: true,
      where: "external_shipment_ref IS NOT NULL AND deleted_at IS NULL",
    },
    { on: ["order_id"] },
    { on: ["store_id"] },
    // AG-015-27: shipments of a supplier order (open-shipment count, per-order reads).
    { on: ["supplier_order_id"] },
  ])

export default Shipment
