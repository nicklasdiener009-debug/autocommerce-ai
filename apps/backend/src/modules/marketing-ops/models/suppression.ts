import { model } from "@medusajs/framework/utils"
import { SUPPRESSION_REASONS } from "../../../lib/marketing-ops/types"

/**
 * A subject that must never receive marketing in this store (unsubscribe,
 * bounce, complaint, admin or legal request). One row per subject and store;
 * checked before any send, whatever the consent says.
 */
const Suppression = model
  .define("marketing_suppression", {
    id: model.id({ prefix: "msup" }).primaryKey(),
    store_id: model.text(),
    subject_key: model.text(),
    reason: model.enum([...SUPPRESSION_REASONS]),
    recorded_by: model.text(),
    recorded_at: model.dateTime(),
  })
  .indexes([{ on: ["store_id", "subject_key"], unique: true }])

export default Suppression
