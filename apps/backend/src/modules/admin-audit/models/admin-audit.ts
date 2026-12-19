import { model } from "@medusajs/framework/utils"

/**
 * Durable admin audit row (B130-01). Insert only (database trigger). Holds
 * the actor id, route pattern, path ids, store id and HTTP status: never a
 * body, query value, header or token.
 */
const AdminAudit = model
  .define("admin_audit", {
    id: model.id({ prefix: "aaud" }).primaryKey(),
    actor_type: model.text(),
    actor_id: model.text(),
    method: model.text(),
    route: model.text(),
    path_ids: model.text(),
    store_id: model.text().nullable(),
    status: model.number(),
    occurred_at: model.dateTime(),
  })
  .indexes([{ on: ["occurred_at"] }, { on: ["actor_id", "occurred_at"] }])

export default AdminAudit
