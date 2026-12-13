import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { INVOICING_MODULE } from "../../../../../../modules/invoicing"
import type InvoicingModuleService from "../../../../../../modules/invoicing/service"
import {
  parse,
  requireStore,
  requireUser,
  routeId,
  ROUTE_ID,
} from "../../../order-ops/shared"
import { sendPdf } from "../../../../../../lib/invoicing/http"

const query = z.strictObject({ store_id: z.string().regex(ROUTE_ID) })

/** GET /admin/ac/invoices/:invoice_id/pdf?store_id: the PDF; another store's id answers 404. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const invoice_id = routeId(req, res, "invoice_id")
  if (!invoice_id) return
  const q = parse(query, req.query, res)
  if (!q) return
  if (!(await requireUser(req, res))) return
  if (!(await requireStore(req, res, q.store_id))) return
  const row = await req.scope
    .resolve<InvoicingModuleService>(INVOICING_MODULE)
    .getDocument(invoice_id, q.store_id)
  if (!row) {
    res.status(404).json({ code: "not_found", message: "not found" })
    return
  }
  await sendPdf(res, row)
}
