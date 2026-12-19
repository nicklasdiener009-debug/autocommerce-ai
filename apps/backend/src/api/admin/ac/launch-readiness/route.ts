import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  launchReadiness,
  readinessSummary,
} from "../../../../lib/launch-readiness/checks"

/** GET /admin/ac/launch-readiness: read-only environment checks (no values). */
export const LAUNCH_READINESS_PATH = "/admin/ac/launch-readiness"

export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  const checks = launchReadiness()
  res.json({ summary: readinessSummary(checks), checks })
}
