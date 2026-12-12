import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { runValidation } from "../../../../../lib/validation/run/run"
import { parse } from "../../lifecycle/shared"
import { deps, requireRunner, runBody, runsQuery, sendError } from "../shared"

/**
 * POST /admin/ac/validation/runs {link_id, store_id}: validates a link in
 * state 4 or 5 for a store that passes its setup check (section 7.2).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // The runner check comes first, so a deleted user gets 403 whatever the
  // body (AG-015-08b, IR-W2-45 L1).
  const actor = await requireRunner(req, res)
  if (!actor) return
  const body = parse(runBody, req.body, res)
  if (!body) return
  try {
    res
      .status(201)
      .json(await runValidation(deps(req), body.link_id, actor, body.store_id))
  } catch (e) {
    sendError(res, e)
  }
}

/** GET /admin/ac/validation/runs[?link_id&product_id&store_id&status&limit&offset], newest first. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = parse(runsQuery, req.query, res)
  if (!query) return
  const { limit, offset, ...filter } = query
  try {
    const found = await deps(req).store.listRuns(filter, { limit, offset })
    res.json({ ...found, limit, offset })
  } catch (e) {
    sendError(res, e)
  }
}
