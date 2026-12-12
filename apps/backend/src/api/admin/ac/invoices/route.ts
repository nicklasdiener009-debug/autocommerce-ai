import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { INVOICING_MODULE } from "../../../../modules/invoicing"
import type InvoicingModuleService from "../../../../modules/invoicing/service"
import { parse, requireStore, requireUser, ROUTE_ID } from "../order-ops/shared"
import { ensureCreditNotesForOrder } from "../../../../lib/invoicing/issue"
import { present } from "../../../../lib/invoicing/http"

const id = z.string().regex(ROUTE_ID)
const query = z.strictObject({ store_id: id, order_id: id })

/** GET /admin/ac/invoices?store_id&order_id: invoice and credit notes of one order of this store. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(query, req.query, res)
  if (!q) return
  if (!(await requireUser(req, res))) return
  if (!(await requireStore(req, res, q.store_id))) return
  await ensureCreditNotesForOrder(req.scope, q.store_id, q.order_id)
  const rows = await req.scope
    .resolve<InvoicingModuleService>(INVOICING_MODULE)
    .listForOrder(q.store_id, q.order_id)
  res.json({ invoices: rows.map(present) })
}
