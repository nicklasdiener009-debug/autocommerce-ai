import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  buildAccountantExport,
  MONTH,
  monthRange,
  zipStored,
} from "../../../../../lib/finance/accountant-export"
import { vatSchemeFromEnv } from "../../../../../lib/invoicing/vat-scheme"
import { INVOICING_MODULE } from "../../../../../modules/invoicing"
import type InvoicingModuleService from "../../../../../modules/invoicing/service"
import { parse } from "../../lifecycle/shared"
import { id, ledger, sendError } from "../shared"

const query = z.strictObject({ store_id: id, month: z.string().regex(MONTH) })

/**
 * GET /admin/ac/finance/accountant-export.zip?store_id&month=YYYY-MM
 * Monthly CSV set for the accountant (entries, refunds, ledger totals with a
 * reconciliation row; invoices, credit notes and VAT by country from the
 * issued invoicing documents, read-only). No personal data. 400 when the
 * month holds more entries than the ledger export cap.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(query, req.query, res)
  if (!q) return
  try {
    const { from, to } = monthRange(q.month)
    const entries = await ledger(req).exportEntries({
      store_id: q.store_id,
      from,
      to,
    })
    const documents = await req.scope
      .resolve<InvoicingModuleService>(INVOICING_MODULE)
      .listForPeriod(q.store_id, from, to)
    const { files } = buildAccountantExport({
      ...q,
      entries,
      documents,
      vat_scheme: vatSchemeFromEnv(),
    })
    res.setHeader("Content-Type", "application/zip")
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="accountant-${q.month}.zip"`
    )
    res.setHeader("Cache-Control", "no-store")
    res.status(200).send(zipStored(files))
  } catch (e) {
    sendError(res, e)
  }
}
