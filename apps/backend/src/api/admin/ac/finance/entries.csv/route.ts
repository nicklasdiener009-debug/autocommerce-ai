import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { entriesCsv } from "../../../../../lib/finance/csv"
import { parse } from "../../lifecycle/shared"
import { exportQuery, ledger, sendError } from "../shared"

/**
 * GET /admin/ac/finance/entries.csv?store_id&from&to
 * RFC 4180, one row per entry, injection-safe, no personal data. 400 when
 * the period holds more than EXPORT_MAX_ROWS entries.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(exportQuery, req.query, res)
  if (!q) return
  try {
    const entries = await ledger(req).exportEntries(q)
    res.setHeader("Content-Type", "text/csv; charset=utf-8")
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="ledger-entries.csv"'
    )
    res.setHeader("Cache-Control", "no-store")
    res.status(200).send(entriesCsv(entries))
  } catch (e) {
    sendError(res, e)
  }
}
