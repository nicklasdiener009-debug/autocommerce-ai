import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { createReport } from "../../../../../lib/research/run"
import {
  actorOf,
  requireActiveActor,
  deps,
  intQuery,
  parseBody,
  reportBody,
  sendError,
} from "../shared"

/** POST /admin/ac/research/reports: build and store a report over the latest scores. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!(await requireActiveActor(req, res))) return
  const body = parseBody(reportBody, req, res)
  if (!body) return
  try {
    res
      .status(201)
      .json({
        report: await createReport(deps(req), { ...body, actor: actorOf(req) }),
      })
  } catch (e) {
    sendError(res, e)
  }
}

/** GET /admin/ac/research/reports[?limit&offset]: stored reports, newest first (no bodies). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  try {
    const reports = await deps(req).store.listReports({
      skip: intQuery(req.query.offset, 0, 0, 1_000_000),
      take: intQuery(req.query.limit, 20, 1, 100),
    })
    res.json({
      reports: reports.map(({ body_json: _b, ...r }) => r),
    })
  } catch (e) {
    sendError(res, e)
  }
}
