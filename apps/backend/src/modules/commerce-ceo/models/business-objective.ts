import { model } from "@medusajs/framework/utils"

/**
 * A versioned business objective of one store (6.8). Append-only: a change
 * is a new version and the previous active version becomes `superseded` in
 * the same transaction. Only a signed-in admin user sets one.
 */
const BusinessObjective = model
  .define("business_objective", {
    id: model.id({ prefix: "bobj" }).primaryKey(),
    store_id: model.text(),
    key: model.text(),
    version: model.number(),
    targets: model.json(),
    status: model.enum(["active", "superseded"]).default("active"),
    note_code: model.text().nullable(),
    set_by: model.text(),
    set_at: model.dateTime(),
  })
  .indexes([
    { on: ["store_id", "key", "version"], unique: true },
    {
      on: ["store_id", "key"],
      unique: true,
      where: "status = 'active' AND deleted_at IS NULL",
    },
  ])

export default BusinessObjective
