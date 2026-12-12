import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { activeAlerts } from "../../../../lib/alerts/medusa"
import { sendError } from "../launch/shared"

/**
 * GET /admin/ac/alerts: active alerts for the control-centre banner
 * (AG-015-21, observability.md section 4). Read only; admin-authenticated by
 * Medusa; rate limit in middlewares.ts.
 */
export const ALERTS_PATH = "/admin/ac/alerts"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  try {
    const alerts = await activeAlerts(req.scope as any)
    res.json({ alerts, count: alerts.length })
  } catch (e) {
    sendError(res, e)
  }
}
