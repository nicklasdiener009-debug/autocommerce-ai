import { model } from "@medusajs/framework/utils"

/**
 * One lifecycle transition (product-lifecycle.md section 2). Append-only:
 * written only through `LifecycleModuleService.recordTransition` (or the
 * back-fill, which uses it); never updated or deleted. `from` is null for a
 * record's first event. String IDs only, no cross-module foreign keys.
 */
const LifecycleEvent = model
  .define("lifecycle_event", {
    id: model.id({ prefix: "lcevt" }).primaryKey(),
    link_id: model.text(),
    product_id: model.text().nullable(),
    store_id: model.text().nullable(),
    from: model.number().nullable(),
    to: model.number(),
    at: model.dateTime(),
    actor_type: model.enum(["system", "admin", "agent"]),
    actor_id: model.text(),
    evidence_ref: model.text(),
    rule_version: model.text(),
  })
  .indexes([{ on: ["link_id", "at"] }])

export default LifecycleEvent
