import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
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
  content_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullish(),
})

/** GET /admin/ac/store-registry/:id/localisation?product_id&locale&status — this store's rows only. */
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
 * POST /admin/ac/store-registry/:id/localisation {product_id, locale, status, content_hash?}.
 * The product must be unlinked (a draft) or linked to this store's sales
 * channel (409 `product_not_in_store`). A job or API key may record `missing` or `machine_draft`; `reviewed` needs
 * a signed-in admin user and the hash of the current draft (403 otherwise).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  const b = parse(body, req.body, res)
  if (!b) return
  try {
    const { profile } = await storeView(req.scope, id)
    const actor = actorOf(req)
    if (actor.type === "admin") {
      const [user] = await req.scope
        .resolve(Modules.USER)
        .listUsers({ id: actor.id }, { take: 1 })
      if (!user)
        return void res.status(403).json({
          code: "forbidden",
          message: "this needs a signed-in admin user",
        })
    }
    const query = req.scope.resolve(
      ContainerRegistrationKeys.QUERY
    ) as unknown as {
      graph: (c: Record<string, unknown>) => Promise<{ data: any[] }>
    }
    const { data } = await query.graph({
      entity: "product",
      fields: ["id", "sales_channels.id"],
      filters: { id: b.product_id },
    })
    const product = data.find((p: any) => p?.id === b.product_id)
    if (!product)
      return void res
        .status(404)
        .json({ code: "product_not_found", message: "product not found" })
    // A product already linked to sales channels must be linked to this store's;
    // an unlinked draft (imports stay unlinked until publish, AG-007-06) is allowed.
    const channels = ((product.sales_channels ?? []) as any[])
      .map((c) => c?.id)
      .filter(Boolean)
    if (channels.length && !channels.includes(profile.sales_channel_id))
      return void res.status(409).json({
        code: "product_not_in_store",
        message: "the product is not sold in this store",
      })
    res.json({
      localisation: await registry(req.scope).setLocalisation(id, b, actor),
    })
  } catch (e) {
    sendError(res, e)
  }
}
