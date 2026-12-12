import type { MedusaResponse } from "@medusajs/framework/http"
import { InvoiceError } from "./document"
import type { InvoiceRow } from "../../modules/invoicing/service"
import { renderPdf } from "./pdf"

/** PDF bytes with download headers; the number is a safe file name. */
export async function sendPdf(res: MedusaResponse, row: InvoiceRow) {
  const bytes = await renderPdf(row.document, {
    number_text: row.number_text,
    issued_at: row.issued_at,
  })
  res.setHeader("Content-Type", "application/pdf")
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${row.number_text}.pdf"`
  )
  res.setHeader("Cache-Control", "private, no-store")
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.status(200).end(bytes)
}

export function present(row: InvoiceRow) {
  return {
    id: row.id,
    kind: row.series,
    number: row.number_text,
    issued_on: row.issued_at.slice(0, 10),
    currency: row.currency,
    gross_minor: row.gross_minor,
    original_invoice_id: row.original_invoice_id,
  }
}

export function sendInvoiceError(res: MedusaResponse, e: unknown) {
  if (e instanceof InvoiceError) {
    res.status(e.status).json({ code: e.code, message: e.message })
    return
  }
  throw e
}
