import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { addAssumption } from "../../../../../../../lib/research/run"
import {
  assumptionBody,
  deps,
  parseBody,
  requireUser,
  sendError,
  validId,
} from "../../../shared"

/**
 * POST /admin/ac/research/candidates/:id/assumptions: an operator assumption
 * (evidence `assumed`, who and when recorded). Signed-in admin users only.
 * Body `{key, value, note?}`; `note` is at most 500 characters and must not
 * contain personal data.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const id = req.params.id
  if (!validId(res, id, "candidate")) return
  const body = parseBody(assumptionBody, req, res)
  if (!body) return
  try {
    const a = await addAssumption(deps(req), id, body, user)
    res.status(201).json({ assumption: { ...a, evidence: "assumed" } })
  } catch (e) {
    sendError(res, e)
  }
}
