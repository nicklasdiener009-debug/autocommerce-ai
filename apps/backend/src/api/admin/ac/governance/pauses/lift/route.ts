import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { governance, requireUser, sendError } from "../../shared"

/** POST /admin/ac/governance/pauses/lift {scope, target?, reason}: admin user only (6.5). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const user = await requireUser(req, res)
  if (!user) return
  try {
    res
      .status(201)
      .json({ pause: await governance(req).liftPause(req.body as never, user) })
  } catch (e) {
    sendError(res, e)
  }
}
