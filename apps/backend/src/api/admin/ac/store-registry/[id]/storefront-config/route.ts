import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { publicStorefrontConfig } from "../../../../../../lib/store-registry"
import { registry, storeView } from "../../../../../../workflows/store-registry"
import { pathId, requireUser, sendError } from "../../shared"

/** GET /admin/ac/store-registry/:id/storefront-config — what this store's storefront may see (allow list). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  try {
    const { entry } = await storeView(req.scope, id)
    res.json({ storefront_config: publicStorefrontConfig(entry) })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/store-registry/:id/storefront-config {theme, legal_pages} (admin user): replaces the config. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = pathId(req, res)
  if (!id) return
  try {
    await storeView(req.scope, id)
    const entry = await registry(req.scope).setStorefrontConfig(
      id,
      req.body,
      actor
    )
    res.json({ storefront_config: publicStorefrontConfig(entry) })
  } catch (e) {
    sendError(res, e)
  }
}
