import { model } from "@medusajs/framework/utils"

/**
 * The stable, lockable budget row (commerce-operations.md 6.4). Unique per
 * (category, mode, store_id, period, period_start, currency) with NULLS NOT
 * DISTINCT: `account_key` carries that tuple (canonical JSON), so the global
 * account (store_id null) is unique too; the migration also adds the
 * NULLS NOT DISTINCT index itself. `mode: simulation` accounts take only
 * simulated actions, `real` accounts only live ones. Limits live in
 * `budget_limit` versions; reservations lock this row (`FOR UPDATE`).
 */
const BudgetAccount = model
  .define("budget_account", {
    id: model.id({ prefix: "gbac" }).primaryKey(),
    account_key: model.text(),
    category: model.enum([
      "ai",
      "advertising",
      "supplier_purchase",
      "refund",
      "infrastructure",
      "other",
    ]),
    mode: model.enum(["real", "simulation"]),
    store_id: model.text().nullable(),
    period: model.enum(["day", "month", "total"]),
    period_start: model.dateTime(),
    currency: model.text(),
  })
  .indexes([
    { on: ["account_key"], unique: true },
    { on: ["category", "mode", "currency", "store_id"] },
  ])

export default BudgetAccount
