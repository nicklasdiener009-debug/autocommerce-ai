import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CATALOGUE_IMPORT_MODULE } from "../../../../../modules/catalogue-import"

/** GET /admin/ac/catalogue-import/runs: latest runs, counts only. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const runs = req.scope.resolve(CATALOGUE_IMPORT_MODULE) as any
  const raw = Number(req.query.limit ?? 20)
  const take = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 100) : 20
  const list = await runs.listCatalogueImportRuns(
    {},
    {
      take,
      order: { started_at: "DESC" },
      select: [
        "id",
        "source_id",
        "mode",
        "status",
        "started_at",
        "finished_at",
        "file_sha256",
        "counts",
      ],
    }
  )
  res.json({ runs: list })
}
