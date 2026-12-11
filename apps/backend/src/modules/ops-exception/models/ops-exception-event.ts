import { model } from "@medusajs/framework/utils"
import { EXCEPTION_ACTIONS } from "../rules"

/** Append-only history of an exception (commerce-operations.md 4.6). */
const OpsExceptionEvent = model
  .define("ops_exception_event", {
    id: model.id({ prefix: "opsexev" }).primaryKey(),
    exception_id: model.text(),
    at: model.dateTime(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    action: model.enum([...EXCEPTION_ACTIONS]),
    note_code: model.text().nullable(),
  })
  .indexes([{ on: ["exception_id", "at"] }])

export default OpsExceptionEvent
