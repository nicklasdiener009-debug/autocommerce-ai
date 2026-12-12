import { model } from "@medusajs/framework/utils"
import {
  ENTRY_KINDS,
  ENTRY_SOURCES,
  ENTRY_STATUSES,
} from "../../../lib/finance/types"

/**
 * One ledger entry (commerce-operations.md 4.7). Insert only: no service
 * method updates or deletes a row. Signed integer minor units.
 */
const FinancialEntry = model
  .define("financial_entry", {
    id: model.id({ prefix: "fent" }).primaryKey(),
    store_id: model.text(),
    order_id: model.text().nullable(),
    supplier_order_id: model.text().nullable(),
    refund_request_id: model.text().nullable(),
    kind: model.enum([...ENTRY_KINDS]),
    amount_minor: model.bigNumber(),
    currency: model.text(),
    status: model.enum([...ENTRY_STATUSES]),
    source: model.enum([...ENTRY_SOURCES]),
    source_ref: model.text(),
    idempotency_key: model.text().unique(),
    corrects_entry_id: model.text().nullable(),
    occurred_at: model.dateTime(),
    recorded_at: model.dateTime(),
    recorded_by: model.text(),
  })
  .indexes([
    { on: ["store_id", "occurred_at"] },
    { on: ["store_id", "order_id"] },
    { on: ["corrects_entry_id"] },
    // AG-015-27: ledger list and reconciliation filter by supplier order.
    {
      on: ["store_id", "supplier_order_id"],
      where: "supplier_order_id IS NOT NULL AND deleted_at IS NULL",
    },
  ])

export default FinancialEntry
