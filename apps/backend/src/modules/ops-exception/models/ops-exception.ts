import { model } from "@medusajs/framework/utils"
import {
  EXCEPTION_KINDS,
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
} from "../rules"

/**
 * One operational problem (commerce-operations.md 4.6). At most one row per
 * `dedupe_key` that is not resolved or dismissed (partial unique index).
 */
const OpsException = model
  .define("ops_exception", {
    id: model.id({ prefix: "opsexc" }).primaryKey(),
    kind: model.enum([...EXCEPTION_KINDS]),
    severity: model.enum([...EXCEPTION_SEVERITIES]),
    store_id: model.text(),
    order_id: model.text().nullable(),
    subject_type: model.text(),
    subject_id: model.text(),
    dedupe_key: model.text(),
    status: model.enum([...EXCEPTION_STATUSES]).default("open"),
    reason_code: model.text(),
    evidence: model.json(),
    responsible_role: model.text(),
    recommended_action: model.text(),
    retry_eligible: model.boolean(),
    attempts: model.number().default(0),
    max_attempts: model.number().default(3),
    next_attempt_at: model.dateTime().nullable(),
    approval_required: model.boolean(),
    resolved_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      name: "IDX_ops_exception_dedupe_open",
      on: ["dedupe_key"],
      unique: true,
      where: "status NOT IN ('resolved', 'dismissed') AND deleted_at IS NULL",
    },
    { on: ["store_id", "status", "kind"] },
    // AG-015-27: admin list newest first, and the per-order filter.
    { on: ["store_id", "created_at"] },
    {
      on: ["store_id", "order_id"],
      where: "order_id IS NOT NULL AND deleted_at IS NULL",
    },
  ])

export default OpsException
