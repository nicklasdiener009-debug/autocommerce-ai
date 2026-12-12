import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { INVOICING_MODULE } from "../../../../../../modules/invoicing"
import type InvoicingModuleService from "../../../../../../modules/invoicing/service"
import {
  ensureCreditNotesForOrder,
  ensureInvoice,
} from "../../../../../../lib/invoicing/issue"
import { present, sendInvoiceError } from "../../../../../../lib/invoicing/http"
import { orderIdForRequest } from "./shared"

/**
 * GET /store/ac/orders/:order_ref/invoices (header x-ac-order-token): the
 * invoice and credit notes of a paid order. Issues the invoice on first use
 * if the order-placed subscriber has not yet. Draft until an accountant checked.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const orderId = await orderIdForRequest(req, res)
  if (!orderId) return
  try {
    const { invoice } = await ensureInvoice(req.scope, orderId).catch((e) => {
      if (e?.code === "not_paid" || e?.code === "seller_not_configured")
        return { invoice: null }
      throw e
    })
    if (!invoice) {
      res.status(200).json({ invoices: [] })
      return
    }
    await ensureCreditNotesForOrder(req.scope, invoice.store_id, orderId)
    const rows = await req.scope
      .resolve<InvoicingModuleService>(INVOICING_MODULE)
      .listForOrder(invoice.store_id, orderId)
    res.status(200).json({ invoices: rows.map(present), draft: true })
  } catch (e) {
    sendInvoiceError(res, e)
  }
}
