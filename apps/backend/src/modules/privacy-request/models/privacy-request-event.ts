import { model } from "@medusajs/framework/utils"

/**
 * Append-only history of a privacy request. `data` holds codes, ids and
 * counts only: no address, no token, no customer text.
 */
const PrivacyRequestEvent = model
  .define("privacy_request_event", {
    id: model.id({ prefix: "prev" }).primaryKey(),
    request_id: model.text(),
    store_id: model.text(),
    type: model.text(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    data: model.json().nullable(),
  })
  .indexes([{ on: ["request_id", "created_at"] }])

export default PrivacyRequestEvent
