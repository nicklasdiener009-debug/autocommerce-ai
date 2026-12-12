import { model } from "@medusajs/framework/utils"

/**
 * Money held against a budget account (6.4). reserved, committed, confirmed
 * and uncertain all count as spent; released does not. Unique per
 * (account_id, idempotency_key), so a repeated authorize reserves nothing new.
 */
const BudgetReservation = model
  .define("budget_reservation", {
    id: model.id({ prefix: "gbre" }).primaryKey(),
    account_id: model.text(),
    idempotency_key: model.text(),
    amount_minor: model.bigNumber(),
    currency: model.text(),
    state: model.enum([
      "reserved",
      "committed",
      "confirmed",
      "released",
      "uncertain",
    ]),
    action: model.text(),
    store_id: model.text().nullable(),
    /** Set when a confirm above the reservation put the account over its limit (review M1). */
    overrun_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["account_id", "idempotency_key"], unique: true },
    { on: ["account_id", "state", "created_at"] },
    { on: ["idempotency_key"] },
    // AG-015-27: reservation list without an account (by state or store, newest first).
    { on: ["state", "created_at"] },
    { on: ["store_id", "created_at"] },
  ])

export default BudgetReservation
