import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parse } from "../../lifecycle/shared"
import {
  actorOf,
  caseBody,
  casesQuery,
  sendError,
  storeScope,
  support,
} from "../shared"
import { refuseDeletedUser } from "../../live-actor"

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
  if (!(await refuseDeletedUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const body = parse(caseBody, req.body, res)
  if (!body) return
  try {
    res
      .status(201)
      .json({ case: await support(req).createCase(store, body, actorOf(req)) })
  } catch (e) {
    sendError(res, e)
  }
}
