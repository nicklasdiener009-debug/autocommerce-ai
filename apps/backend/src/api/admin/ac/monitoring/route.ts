import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  monitoringReport,
  type MonitoringPorts,
} from "../../../../lib/monitoring/load"
import { containerMonitoringPorts } from "../../../../lib/monitoring/medusa"
import {
  MONITORING_RULES_VERSION,
  SEVERITIES,
} from "../../../../lib/monitoring/types"
import { ROUTE_ID, parse } from "../lifecycle/shared"
import { sendError } from "../launch/shared"

/**
 * GET /admin/ac/monitoring[?store_id][&severity]: findings per published
 * product and store (product-lifecycle.md section 7.2 "Monitoring"). Read
 * only: it never unpublishes, changes a price or writes a row; an admin
 * decides. Medusa authenticates every /admin route, so a secret API key can
 * read it too. The rate-limit entry lives in middlewares.ts (lead).
 */

export const MONITORING_PATH = "/admin/ac/monitoring"

export const monitoringQuery = z.strictObject({
  store_id: z.string().regex(ROUTE_ID).optional(),
  severity: z.enum(SEVERITIES).optional(),
})

/** Overridable in unit tests; the app reads through the container. */
export const portsOf = (req: MedusaRequest): MonitoringPorts =>
  containerMonitoringPorts(req.scope)

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = parse(monitoringQuery, req.query, res)
  if (!query) return
  try {
    const ports = portsOf(req)
    if (
      query.store_id &&
      !(await ports.listStores()).some((s) => s.id === query.store_id)
    ) {
      res
        .status(404)
        .json({ code: "store_not_found", message: "store not found" })
      return
    }
    const report = await monitoringReport(ports, query)
    res.json({
      rules_version: MONITORING_RULES_VERSION,
      generated_at: report.generated_at,
      count: report.findings.length,
      findings: report.findings,
    })
  } catch (e) {
    sendError(res, e)
  }
}
