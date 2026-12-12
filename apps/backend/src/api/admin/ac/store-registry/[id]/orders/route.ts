import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  listStoreOrders,
  storeView,
} from "../../../../../../workflows/store-registry"
import { page, parse, pathId, sendError } from "../../shared"

/** GET /admin/ac/store-registry/:id/orders?limit&offset — Medusa orders of this store's sales channel only. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const q = parse(z.strictObject(page), req.query, res)
  if (!q) return
  try {
    const { profile } = await storeView(req.scope, id)
    res.json({
      ...(await listStoreOrders(req.scope, profile, q)),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}
