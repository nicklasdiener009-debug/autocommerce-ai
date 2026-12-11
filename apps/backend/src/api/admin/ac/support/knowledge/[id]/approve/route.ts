import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../../lifecycle/shared"
import {
  emptyBody,
  pathId,
  requireUser,
  sendError,
  storeScope,
  support,
} from "../../../shared"

/** POST /admin/ac/support/knowledge/:id/approve: admin user only (API keys 403); items of other stores are 404. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "knowledge item")
  if (!parse(emptyBody, req.body, res)) return
  try {
    res.json({ item: await support(req).approveKnowledge(store, id, user) })
  } catch (e) {
    sendError(res, e)
  }
}
