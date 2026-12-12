import { model } from "@medusajs/framework/utils"

/**
 * Last number issued per (seller_key, series). The row lock of the
 * increment serialises concurrent issuers; a trigger allows only +1 steps
 * and a deferred trigger requires the invoice with that number to exist at
 * commit, so a number is never skipped.
 */
const AcInvoiceCounter = model
  .define("ac_invoice_counter", {
    id: model.id({ prefix: "acinvc" }).primaryKey(),
    seller_key: model.text(),
    series: model.enum(["invoice", "credit_note"]),
    last_number: model.number(),
  })
  .indexes([
    {
      name: "IDX_ac_invoice_counter_seller_series",
      on: ["seller_key", "series"],
      unique: true,
      where: "deleted_at IS NULL",
    },
  ])

export default AcInvoiceCounter
