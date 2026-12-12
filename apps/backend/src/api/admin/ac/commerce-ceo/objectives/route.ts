import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ceo,
  objectivesQuery,
  parse,
  requireUser,
  sendError,
  storeQuery,
  scoped,
} from "../shared"

/** GET /admin/ac/commerce-ceo/objectives?store_id[&key&history]: active objectives, or every version. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = await scoped(req, res, objectivesQuery)
  if (!q) return
  try {
    const objectives = await ceo(req).listObjectives(q.store_id, {
      key: q.key,
      history: q.history === "true",
    })
    res.json({ objectives })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/commerce-ceo/objectives?store_id {key, targets, note_code?}:
 * a new objective version (the previous one is superseded). Admin user only.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Actor first (AG-015-27): an API key or a deleted user gets 403 before the query or body is read.
  const user = await requireUser(req, res)
  if (!user) return
  const q = await scoped(req, res, storeQuery)
  if (!q) return
  try {
    const objective = await ceo(req).setObjective(
      q.store_id,
      req.body as never,
      user
    )
    res.status(201).json({ objective })
  } catch (e) {
    sendError(res, e)
  }
}
