import { model } from "@medusajs/framework/utils"

/**
 * Append-only limit versions of a budget account (6.4). The newest version
 * applies; only an admin user writes one, under the account's row lock.
 */
const BudgetLimit = model
  .define("budget_limit", {
    id: model.id({ prefix: "gbli" }).primaryKey(),
    account_id: model.text(),
    limit_minor: model.bigNumber(),
    version: model.number(),
    set_by: model.text(),
    set_at: model.dateTime(),
    decision_ref: model.text().nullable(),
  })
  .indexes([{ on: ["account_id", "version"], unique: true }])

export default BudgetLimit
