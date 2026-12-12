import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  buildOverview,
  type OverviewPorts,
} from "../../../../lib/overview/build"
import { containerOverviewPorts } from "../../../../lib/overview/medusa"
import { clientIpKey, envInt, rateLimit } from "../../../../lib/rate-limit"
import { requireUser, sendError } from "../launch/shared"
import { parse } from "../lifecycle/shared"

/**
 * GET /admin/ac/overview: the owner's one-screen overview (AG-015-41).
 * Read only, per store, signed-in admin user only (API keys get 403). Every
 * tile fails closed to `{state: "unavailable"}`; only a bad request, a
 * missing user or an unreadable store list changes the HTTP status.
 */
export const OVERVIEW_PATH = "/admin/ac/overview"

export const overviewRateLimit = rateLimit({
  name: "overview_admin_ip",
  limit: () => envInt("OVERVIEW_ADMIN_RATE_LIMIT", 30),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

/** Overridable in unit tests; the app reads through the container. */
export const portsOf = (req: MedusaRequest): OverviewPorts =>
  containerOverviewPorts(req.scope as any)

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!parse(z.strictObject({}), req.query, res)) return
  if (!(await requireUser(req, res))) return
  try {
    res.json({ overview: await buildOverview(portsOf(req)) })
  } catch (e) {
    sendError(res, e)
  }
}
