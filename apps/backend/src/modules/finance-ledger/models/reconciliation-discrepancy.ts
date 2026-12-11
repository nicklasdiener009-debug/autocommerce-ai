import { model } from "@medusajs/framework/utils"
import { DISCREPANCY_CODES } from "../../../lib/finance/types"

/** One finding of a run (commerce-operations.md 4.7). Insert only. */
const ReconciliationDiscrepancy = model
  .define("reconciliation_discrepancy", {
    id: model.id({ prefix: "recdis" }).primaryKey(),
    run_id: model.text(),
    store_id: model.text(),
    order_id: model.text().nullable(),
    code: model.enum([...DISCREPANCY_CODES]),
    ref: model.text(),
    expected_minor: model.bigNumber().nullable(),
    actual_minor: model.bigNumber().nullable(),
    currency: model.text().nullable(),
    details: model.json(),
    /** The ops_exception dedupe key this finding opens (one open exception per problem). */
    dedupe_key: model.text(),
  })
  .indexes([{ on: ["run_id"] }])

export default ReconciliationDiscrepancy
