import { model } from "@medusajs/framework/utils"

/**
 * One issued invoice or credit note. Append-only: database triggers refuse
 * UPDATE, DELETE and TRUNCATE, and an INSERT must carry exactly the number the
 * counter holds, so numbers per (seller_key, series) are 1..n without gaps.
 * Written only through the invoicing service (raw SQL in one transaction);
 * the generated writers are not used.
 */
const AcInvoice = model
  .define("ac_invoice", {
    id: model.id({ prefix: "acinv" }).primaryKey(),
    store_id: model.text(),
    order_id: model.text(),
    seller_key: model.text(),
    series: model.enum(["invoice", "credit_note"]),
    /** 1..n per (seller_key, series). */
    number: model.number(),
    number_text: model.text(),
    original_invoice_id: model.text().nullable(),
    refund_request_id: model.text().nullable(),
    currency: model.text(),
    locale: model.text(),
    /** Integer minor units, negative on a credit note. */
    gross_minor: model.number(),
    issued_at: model.dateTime(),
    /** Frozen document (seller, buyer, lines, VAT groups) as issued. */
    document: model.json(),
  })
  .indexes([
    {
      name: "IDX_ac_invoice_seller_series_number",
      on: ["seller_key", "series", "number"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_ac_invoice_order_invoice",
      on: ["order_id"],
      unique: true,
      where: "deleted_at IS NULL AND series = 'invoice'",
    },
    {
      name: "IDX_ac_invoice_refund_request",
      on: ["refund_request_id"],
      unique: true,
      where: "deleted_at IS NULL AND refund_request_id IS NOT NULL",
    },
    { on: ["store_id", "order_id"] },
  ])

export default AcInvoice
