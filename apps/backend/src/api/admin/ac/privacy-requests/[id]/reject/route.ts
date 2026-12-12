import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  pathId,
  privacy,
  rejectBody,
  requireUser,
  sendError,
  storeScope,
} from "../../shared"

/** POST /admin/ac/privacy-requests/:id/reject {reason}: closes an open request (admin user only). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  const body = parse(rejectBody, req.body, res)
  if (!body) return
  try {
    res.json({
      request: await privacy(req).rejectRequest(store, id, body.reason, {
        type: "admin",
        id: user,
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
