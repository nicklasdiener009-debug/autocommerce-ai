import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { LOCALISATION_STATUSES } from "../../../../../../lib/store-registry"
import { registry, storeView } from "../../../../../../workflows/store-registry"
import { actorOf, page, parse, pathId, routeId, sendError } from "../../shared"

const listQuery = z.strictObject({
  product_id: routeId.optional(),
  locale: z.string().max(16).optional(),
  status: z.enum(LOCALISATION_STATUSES).optional(),
  ...page,
})
const body = z.strictObject({
  product_id: routeId,
  locale: z.string().max(16),
  status: z.enum(LOCALISATION_STATUSES),
  content_hash: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
})

/** GET /admin/ac/stores/:id/localisation?product_id&locale&status — this store's rows only. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const q = parse(listQuery, req.query, res)
  if (!q) return
  try {
    await storeView(req.scope, id)
    const r = await registry(req.scope).listLocalisation(id, q)
    res.json({ ...r, limit: q.limit, offset: q.offset })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/stores/:id/localisation {product_id, locale, status, content_hash?}.
 * A job or API key may record `missing` or `machine_draft`; `reviewed` needs
 * a signed-in admin user and the hash of the current draft (403 otherwise).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const b = parse(body, req.body, res)
  if (!b) return
  try {
    await storeView(req.scope, id)
    const actor = actorOf(req)
    if (actor.type === "admin") {
      const [user] = await req.scope.resolve(Modules.USER).listUsers({ id: actor.id }, { take: 1 })
      if (!user) return void res.status(403).json({ code: "forbidden", message: "this needs a signed-in admin user" })
    }
    const [product] = await req.scope.resolve(Modules.PRODUCT).listProducts({ id: b.product_id }, { take: 1, select: ["id"] })
    if (!product) return void res.status(404).json({ code: "product_not_found", message: "product not found" })
    res.json({ localisation: await registry(req.scope).setLocalisation(id, b, actor) })
  } catch (e) {
    sendError(res, e)
  }
}
