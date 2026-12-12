import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { classifyCase } from "../../../../../lib/support/pipeline"
import { parse } from "../../lifecycle/shared"
import {
  actorOf,
  caseBody,
  casesQuery,
  sendError,
  storeScope,
  support,
} from "../shared"

/** GET /admin/ac/support/cases[?status&category&priority&limit&offset]: the store's cases, newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(casesQuery, req.query, res)
  if (!q) return
  const { limit, offset, ...filter } = q
  try {
    res.json({
      ...(await support(req).listCases(store, filter, { limit, offset })),
      limit,
      offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/support/cases {market?, language, channel, body}: manual intake. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const body = parse(caseBody, req.body, res)
  if (!body) return
  try {
    const actor = actorOf(req)
    const created = await support(req).createCase(store, body, actor)
    // Auto-classify at intake: a case never sits in `new`. A failure leaves it
    // escalated for review (never auto-handled).
    let result = created
    try {
      result = await classifyCase(support(req), store, created.id, actor)
    } catch {
      result = await support(req).escalateCase(
        store,
        created.id,
        ["manual_review"],
        actor
      )
    }
    res.status(201).json({ case: result })
  } catch (e) {
    sendError(res, e)
  }
}
