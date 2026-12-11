import { model } from "@medusajs/framework/utils"

/**
 * Append-only case history (5.1). `data` holds codes and ids only: no
 * message text, no token, no personal data.
 */
const SupportCaseEvent = model
  .define("support_case_event", {
    id: model.id({ prefix: "sevt" }).primaryKey(),
    case_id: model.text(),
    store_id: model.text(),
    type: model.text(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    data: model.json().nullable(),
  })
  .indexes([{ on: ["case_id", "created_at"] }])

export default SupportCaseEvent
