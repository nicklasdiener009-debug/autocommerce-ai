import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  emptyBody,
  pathId,
  privacy,
  requireUser,
  sendError,
  storeScope,
} from "../../shared"

/** POST /admin/ac/privacy-requests/:id/start: verified → in_progress (admin user only). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  if (!parse(emptyBody, req.body, res)) return
  try {
    res.json({
      request: await privacy(req).startRequest(store, id, {
        type: "admin",
        id: user,
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
