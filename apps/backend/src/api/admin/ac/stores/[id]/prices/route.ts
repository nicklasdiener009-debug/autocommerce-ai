import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { liveStoreIds } from "../../../../../../lib/launch/publish/state"
import { storeSetup } from "../../../../../../modules/store-launch/setup"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { launchDeps, sendError } from "../../../launch/shared"

const body = z.strictObject({
  prices: z
    .array(
      z.strictObject({
        variant_id: z.string().regex(ROUTE_ID),
        amount: z.union([
          z.string().regex(/^[1-9][0-9]{0,14}$/),
          z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        ]),
        currency: z.literal("eur"),
        region_id: z.string().regex(ROUTE_ID).nullable().optional(),
      })
    )
    .min(1)
    .max(1000),
})

/**
 * POST /admin/ac/stores/:id/prices {prices}: writes store prices into the
 * store's own list (store_launch service). A selling-price change of a
 * product that is live in this store needs a store-bound price approval
 * (section 7.2), which no route grants yet: 409 `price_approval_required`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  const input = parse(body, req.body, res)
  if (!input) return
  try {
    const deps = launchDeps(req)
    await deps.stores.getStore(sid)
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "variant",
      fields: ["id", "product_id"],
      filters: { id: [...new Set(input.prices.map((p) => p.variant_id))] },
    })
    const products = [
      ...new Set((data as any[]).map((v) => v.product_id).filter(Boolean)),
    ] as string[]
    for (const product_id of products)
      if ((await liveStoreIds(deps, product_id)).includes(sid)) {
        res.status(409).json({
          code: "price_approval_required",
          message:
            "the product is live in this store; a price change needs a price approval",
        })
        return
      }
    res.json(await storeSetup(req.scope).setStorePrices(sid, input.prices))
  } catch (e) {
    sendError(res, e)
  }
}
