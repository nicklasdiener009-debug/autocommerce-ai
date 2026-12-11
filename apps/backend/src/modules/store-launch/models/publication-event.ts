import { model } from "@medusajs/framework/utils"

/**
 * One publication, unpublication or rollback of a product in one store
 * (product-lifecycle.md section 7.2). Inserted `pending` in the transaction
 * that consumes the approval; one approval belongs to at most one event.
 * Wave 2 writes it; this task only creates the table.
 */
const PublicationEvent = model
  .define("publication_event", {
    id: model.id({ prefix: "pubevt" }).primaryKey(),
    link_id: model.text(),
    product_id: model.text(),
    store_id: model.text(),
    kind: model.enum(["publish", "unpublish", "rollback"]),
    approval_id: model.text().nullable(),
    status: model.enum(["pending", "applied", "failed"]).default("pending"),
    /** { product_status, store: StoreState } */
    before: model.json(),
    intended: model.json(),
    after: model.json().nullable(),
    actor_type: model.enum(["admin", "system"]),
    actor_id: model.text(),
    finished_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["product_id", "store_id"] },
    { on: ["status"] },
    {
      on: ["approval_id"],
      unique: true,
      where: "approval_id IS NOT NULL",
    },
  ])

export default PublicationEvent
