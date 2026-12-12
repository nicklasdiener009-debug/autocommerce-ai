import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { storeSetup } from "../../../../../../modules/store-launch"
import { storeView } from "../../../../../../workflows/store-registry"
import { pathId, sendError } from "../../shared"

/** GET /admin/ac/stores/:id/registry — registry entry, store_profile and the store's current setup problems. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  try {
    const { entry, profile } = await storeView(req.scope, id)
    const setup_problems = await storeSetup(req.scope).inspectStore(id)
    res.json({ store: entry, profile, setup_problems })
  } catch (e) {
    sendError(res, e)
  }
}
