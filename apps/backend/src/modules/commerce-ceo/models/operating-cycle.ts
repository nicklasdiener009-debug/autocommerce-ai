import { model } from "@medusajs/framework/utils"
import { CYCLE_KINDS, CYCLE_STATUSES } from "../../../lib/commerce-ceo/types"

/**
 * One bounded operating cycle of a store (6.8). At most one `running` cycle
 * per store (partial unique index = concurrency limit 1); idempotent per
 * (store_id, idempotency_key). A failed cycle is `dead_lettered` and linked
 * to its ops_exception.
 */
const OperatingCycle = model
  .define("operating_cycle", {
    id: model.id({ prefix: "bcyc" }).primaryKey(),
    store_id: model.text(),
    kind: model.enum([...CYCLE_KINDS]),
    idempotency_key: model.text(),
    status: model.enum([...CYCLE_STATUSES]),
    max_steps: model.number(),
    max_runtime_ms: model.number(),
    steps_done: model.number().default(0),
    started_at: model.dateTime(),
    finished_at: model.dateTime().nullable(),
    stop_reason: model.text().nullable(),
    step_log: model.json(),
    requested_by_type: model.text(),
    requested_by: model.text(),
    error_code: model.text().nullable(),
    exception_id: model.text().nullable(),
  })
  .indexes([
    { on: ["store_id", "idempotency_key"], unique: true },
    {
      on: ["store_id"],
      unique: true,
      where: "status = 'running' AND deleted_at IS NULL",
    },
    { on: ["store_id", "started_at"] },
  ])

export default OperatingCycle
