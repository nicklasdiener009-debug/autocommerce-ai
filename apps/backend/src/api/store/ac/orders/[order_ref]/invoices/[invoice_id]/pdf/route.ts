import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { INVOICING_MODULE } from "../../../../../../../../modules/invoicing"
import type InvoicingModuleService from "../../../../../../../../modules/invoicing/service"
import { sendPdf } from "../../../../../../../../lib/invoicing/http"
import { orderIdForRequest } from "../../shared"

const ID = /^[A-Za-z0-9_-]{1,128}$/

/** GET /store/ac/orders/:order_ref/invoices/:invoice_id/pdf (x-ac-order-token): a document of this order only. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const orderId = await orderIdForRequest(req, res)
  if (!orderId) return
  const id = req.params.invoice_id
  const row = ID.test(id ?? "")
    ? await req.scope
        .resolve<InvoicingModuleService>(INVOICING_MODULE)
        .getDocument(id, null)
    : null
  if (!row || row.order_id !== orderId) {
    res.status(404).json({ code: "not_found", message: "not found" })
    return
  }
  await sendPdf(res, row)
}
