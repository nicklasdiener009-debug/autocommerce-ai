import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  buildAccountantExport,
  MONTH,
  monthRange,
  zipStored,
} from "../../../../../lib/finance/accountant-export"
import { parse } from "../../lifecycle/shared"
import { id, ledger, sendError } from "../shared"

const query = z.strictObject({ store_id: id, month: z.string().regex(MONTH) })

/**
 * GET /admin/ac/finance/accountant-export.zip?store_id&month=YYYY-MM
 * Monthly CSV set for the accountant (entries, refunds, ledger totals with a
 * reconciliation row; invoices, credit notes and VAT by country are
 * placeholders until the VAT stack is merged). No personal data. 400 when the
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
    const { files } = buildAccountantExport({ ...q, entries })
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
