import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { runRetention } from "../../../../jobs/data-retention"
import { PRIVACY_REQUEST_MODULE } from "../../../../modules/privacy-request"
import type PrivacyRequestModuleService from "../../../../modules/privacy-request/service"

/**
 * GET /admin/ac/retention-report: last retention runs (counts only).
 * POST: one dry run NOW (forces DATA_RETENTION=dry whatever the env says, so
 * it deletes nothing) and returns what would be anonymised. Counts only.
 */
export const RETENTION_REPORT_PATH = "/admin/ac/retention-report"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const svc = req.scope.resolve<PrivacyRequestModuleService>(
    PRIVACY_REQUEST_MODULE
  )
  res.json({ runs: await svc.recentRetentionRuns(20) })
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const counts = await runRetention(req.scope as never, new Date(), {
    ...process.env,
    DATA_RETENTION: "dry",
  })
  res.json({ dry_run: counts })
}
