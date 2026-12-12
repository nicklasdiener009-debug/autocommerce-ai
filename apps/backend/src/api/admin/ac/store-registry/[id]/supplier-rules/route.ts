import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { registry, storeView } from "../../../../../../workflows/store-registry"
import { pathId, requireUser, sendError } from "../../shared"

/** GET /admin/ac/store-registry/:id/supplier-rules — per market `{blocked_supplier_ids}` (regional routing input). */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  try {
    const { entry } = await storeView(req.scope, id)
    res.json({ supplier_rules: entry.supplier_rules, markets: entry.markets })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/store-registry/:id/supplier-rules {<market>: {blocked_supplier_ids}} (admin user). */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = pathId(req, res)
  if (!id) return
  try {
    await storeView(req.scope, id)
    const entry = await registry(req.scope).setSupplierRules(
      id,
      req.body,
      actor
    )
    res.json({ supplier_rules: entry.supplier_rules, markets: entry.markets })
  } catch (e) {
    sendError(res, e)
  }
}
