import { model } from "@medusajs/framework/utils"

/**
 * A per-store run lock (RS-L5): one row per lock key while a generate or
 * score run is active. The unique key makes a second concurrent run fail
 * cleanly; `expires_at` frees a lock left behind by a crashed process.
 */
const ResearchRunLock = model
  .define("research_run_lock", {
    id: model.id({ prefix: "rlock" }).primaryKey(),
    lock_key: model.text(),
    holder: model.text(),
    expires_at: model.dateTime(),
  })
  .indexes([{ on: ["lock_key"], unique: true }])

export default ResearchRunLock
