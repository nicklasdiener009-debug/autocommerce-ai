import { randomUUID } from "node:crypto"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { periodFor } from "../../../../../lib/commerce-ceo/report"
import { generateReport } from "../../../../../workflows/commerce-ceo/reports"
import {
  ceo,
  parse,
  reportBody,
  reportsQuery,
  requireUser,
  sendError,
  storeQuery,
  scoped,
} from "../shared"

/** GET /admin/ac/commerce-ceo/reports?store_id[&kind&limit&offset]: report headers, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, reportsQuery)
  if (!q) return
  try {
    const { store_id, limit, offset, ...filter } = q
    res.json(await ceo(req).listReports(store_id, filter, { limit, offset }))
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/commerce-ceo/reports?store_id {kind, at?}: generates the
 * daily or weekly report for the period containing `at` (default now) and
 * stores it. A record only; nothing is sent. Admin user only.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Actor first (AG-015-27): an API key or a deleted user gets 403 before the query or body is read.
  const user = await requireUser(req, res)
  if (!user) return
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  const b = parse(reportBody, req.body, res)
  if (!b) return
  const period = periodFor(b.kind, b.at ?? new Date())
  try {
    const { report } = await generateReport(
      req.scope,
      {
        store_id: q.store_id,
        kind: b.kind,
        period,
        idempotency_key: `manual:${b.kind}:${randomUUID()}`,
      },
      user
    )
    res.status(201).json({ report })
  } catch (e) {
    sendError(res, e)
  }
}
