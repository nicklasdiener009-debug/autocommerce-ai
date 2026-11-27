import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CATALOGUE_IMPORT_MODULE } from "../../../../../../modules/catalogue-import"
import { reportCsv } from "../../../../../../modules/catalogue-import/lib/report"
import { storedReport } from "../../../../../../modules/catalogue-import/lib/run"

/** GET /admin/ac/catalogue-import/runs/:id[?format=csv] */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = req.params.id
  if (!/^cimp_[A-Za-z0-9]{1,40}$/.test(id ?? "")) {
    res.status(404).json({ code: "not_found", message: "run not found" })
    return
  }
  const runs = req.scope.resolve(CATALOGUE_IMPORT_MODULE) as any
  const [run] = await runs.listCatalogueImportRuns({ id })
  if (!run) {
    res.status(404).json({ code: "not_found", message: "run not found" })
    return
  }
  const report = storedReport(run)
  if (req.query.format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8")
    res.setHeader("Content-Disposition", `attachment; filename="${run.id}.csv"`)
    res.send(reportCsv(report))
    return
  }
  res.json({ report })
}
