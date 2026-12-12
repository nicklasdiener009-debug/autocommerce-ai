import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { resolveGovernance } from "../../../../lib/ops/governance-port"
import {
  buildFeed,
  toTsv,
  toXml,
  type FeedProduct,
} from "../../../../lib/product-feed/build"
import { STORE_LAUNCH_MODULE } from "../../../../modules/store-launch/setup"
import { keyStore } from "../support/shared"

export const FEED_PATH = "/store/ac/feed"

/**
 * GET /store/ac/feed[?format=tsv] (AG-013-16): the Google Merchant free
 * listings feed of the store of the publishable key. Read-only, no upload.
 * Closed (403 `feed_disabled`) unless the store has publication enabled and
 * STOREFRONT_INDEXING=1; paused publication answers 423 `feed_paused`.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const channel = keyStore(req)
  if (!channel) {
    res.status(400).json({
      code: "store_scope_required",
      message: "the publishable key must belong to exactly one store",
    })
    return
  }
  const stores = (await (
    req.scope.resolve(STORE_LAUNCH_MODULE) as any
  ).findStoreByChannel(channel)) as any
  if (!stores) {
    res.status(404).json({ code: "store_not_found", message: "no such store" })
    return
  }
  if (!stores.publication_enabled || process.env.STOREFRONT_INDEXING !== "1") {
    res.status(403).json({ code: "feed_disabled", message: "feed is off" })
    return
  }
  const paused = await resolveGovernance(req.scope).isPaused({
    action: "publication.publish",
    store_id: stores.id,
  })
  if (paused) {
    res.status(423).json({ code: "feed_paused", message: "feed is paused" })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "handle",
      "title",
      "description",
      "thumbnail",
      "status",
      "metadata",
      "sales_channels.id",
      "variants.id",
      "variants.sku",
      "variants.title",
      "variants.barcode",
      "variants.price_set.id",
    ],
    filters: { status: "published" },
  })
  const products = (data as any[]).filter((p) =>
    (p.sales_channels ?? []).some((c: any) => c?.id === channel)
  )
  const sets = new Map<string, string>()
  for (const p of products)
    for (const v of p.variants ?? [])
      if (v?.price_set?.id) sets.set(v.price_set.id, v.id)
  const amounts = new Map<string, number>()
  if (sets.size) {
    const pricing = req.scope.resolve(Modules.PRICING)
    const rows = await pricing.listPrices(
      { price_list_id: [stores.price_list_id] } as any,
      { relations: ["price_set"], take: null } as any
    )
    for (const r of rows as any[]) {
      const vid = sets.get(r.price_set_id ?? r.price_set?.id)
      if (vid && r.currency_code === "eur") amounts.set(vid, Number(r.amount))
    }
  }
  const feedProducts: FeedProduct[] = products.map((p) => ({
    ...p,
    variants: (p.variants ?? []).map((v: any) => ({
      ...v,
      amount: amounts.get(v.id),
    })),
  }))
  const items = buildFeed(stores, feedProducts)
  if (req.query?.format === "tsv") {
    res.status(200).type("text/tab-separated-values").send(toTsv(items))
    return
  }
  res.status(200).type("application/xml").send(toXml(stores, items))
}
