import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parse } from "../../lifecycle/shared"
import {
  analytics,
  entryBody,
  requireStore,
  requireUser,
  sendError,
} from "../shared"

/**
 * POST /admin/ac/measurement/entries: an entered invoice, shipping cost,
 * payment fee, refund or "refunds checked until" date. A person's
 * statement: signed-in admin users only, recorded as `entered_by`.
 * Append-only; a correction is a new entry.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const body = parse(entryBody, req.body, res)
  if (!body) return
  try {
    if (!(await requireStore(req, res, body.store_id))) return
    const entry = await analytics(req).addEntry({ ...body, entered_by: user })
    res.status(201).json({
      entry: { ...entry, entered_at: entry.entered_at.toISOString() },
    })
  } catch (e) {
    sendError(res, e)
  }
}
