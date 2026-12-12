import { model } from "@medusajs/framework/utils"

/**
 * A marketing plan for one validated product in one store and market
 * (brief AG-013-02 deliverable 1). `economics` is the plan-economics-v1
 * snapshot (break-even CAC and ROAS, label `estimated`) taken when the plan
 * was created; `validation_run_id` names the run it came from. Written only
 * by the marketing_ops service; every query filters by `store_id`.
 */
const MarketingPlan = model
  .define("marketing_plan", {
    id: model.id({ prefix: "mplan" }).primaryKey(),
    store_id: model.text(),
    product_id: model.text(),
    link_id: model.text(),
    variant_id: model.text(),
    market: model.text(),
    objective: model.text(),
    channels: model.json(),
    status: model.enum(["draft", "approved", "retired"]).default("draft"),
    economics: model.json(),
    validation_run_id: model.text(),
    kind: model.text().default("simulation"),
    idempotency_key: model.text(),
    created_by: model.text(),
    approved_by: model.text().nullable(),
    approved_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["store_id", "idempotency_key"], unique: true },
    { on: ["store_id", "product_id"] },
  ])

export default MarketingPlan
