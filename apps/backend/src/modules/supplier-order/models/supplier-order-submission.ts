import { model } from "@medusajs/framework/utils"

/**
 * One submission attempt (commerce-operations.md 4.4). At most one attempt
 * per supplier order is live (`claimed` or `sent`): a partial unique index
 * enforces it in the database. `sent` is committed before the network call,
 * so a crashed worker leaves `sent` behind, which a sweep turns into
 * `uncertain` (never re-sent).
 */
const SupplierOrderSubmission = model
  .define("supplier_order_submission", {
    id: model.id({ prefix: "susub" }).primaryKey(),
    supplier_order_id: model.text(),
    attempt: model.number(),
    state: model.enum([
      "claimed",
      "sent",
      "accepted",
      "rejected",
      "uncertain",
      "not_sent",
    ]),
    claimed_by: model.text(),
    claimed_at: model.dateTime(),
    lease_until: model.dateTime(),
    request_hash: model.text(),
    governance_key: model.text(),
    sent_at: model.dateTime().nullable(),
    outcome_code: model.text().nullable(),
    finished_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      on: ["supplier_order_id"],
      unique: true,
      where: "state IN ('claimed', 'sent') AND deleted_at IS NULL",
    },
    { on: ["supplier_order_id", "attempt"], unique: true },
    { on: ["state", "lease_until"] },
  ])

export default SupplierOrderSubmission
