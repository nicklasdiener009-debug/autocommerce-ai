import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  type ProductLease,
  withProductLock,
} from "../../../../../../lib/launch/publish/publish"
import { liveStoreIds } from "../../../../../../lib/launch/publish/state"
import { pauseCheck, pausedBody } from "../../../../../../lib/ops/pause-guard"
import { storeSetup } from "../../../../../../modules/store-launch/setup"
import { ROUTE_ID, notFound, parse } from "../../../lifecycle/shared"
import { launchDeps, requireUser, sendError } from "../../../launch/shared"

/**
 * Region-less rows only: publication writes and reads back region-less list
 * rows (section 7.2), and a regional row would shadow them. The schema is
 * strict, so `region_id` is a 400.
 */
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
      })
    )
    .min(1)
    .max(1000),
})

/**
 * POST /admin/ac/stores/:id/prices {prices}: writes store prices into the
 * store's own list (store_launch service). A price write is a person's act:
 * a secret API key gets 403. A selling-price change of a product that is
 * live in, or linked to, this store needs a store-bound price approval
 * (section 7.2), which no route grants yet: 409 `price_approval_required`.
 *
 * The check and the write run under the publication lock of every product
 * in the body (taken in id order), so a publication cannot link a product
 * between the check and the write. A held lock answers 423
 * `publication_busy`.
 *
 * A governance pause that stops `price.apply` for this store (global, store,
 * restricted category or `price_changes`) answers 409 `paused` and writes
 * nothing; it is checked under the locks, immediately before the write
 * (commerce-operations.md 6.5, AG-015-09).
 */
const PRICE_ACTION = "price.apply"
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  // Who may write before what is written (AG-015-08).
  if (!(await requireUser(req, res))) return
  const input = parse(body, req.body, res)
  if (!input) return
  try {
    const deps = launchDeps(req)
    const store = await deps.stores.getStore(sid)
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    // A variant's product never changes, so the ids can be read unlocked.
    const { data: variants } = await query.graph({
      entity: "variant",
      fields: ["id", "product_id"],
      filters: { id: [...new Set(input.prices.map((p) => p.variant_id))] },
    })
    const ids = [
      ...new Set(
        (variants as any[]).map((v) => v.product_id).filter(Boolean) as string[]
      ),
    ].sort()

    /** Live by the publication record, or linked to the store now. */
    const blocked = async (): Promise<boolean> => {
      // Unknown variants only: the service answers 404.
      if (!ids.length) return false
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "sales_channels.id"],
        filters: { id: ids },
      })
      for (const p of data as any[])
        if (
          (p.sales_channels ?? []).some(
            (c: any) => c?.id === store.sales_channel_id
          )
        )
          return true
      for (const product_id of ids)
        if ((await liveStoreIds(deps, product_id)).includes(sid)) return true
      return false
    }

    const leases: ProductLease[] = []
    const isPaused = pauseCheck(req.scope)
    const locked = async (
      i: number
    ): Promise<"blocked" | "paused" | object> => {
      if (i < ids.length)
        return withProductLock(deps.lock, ids[i], (lease) => {
          leases.push(lease)
          return locked(i + 1)
        })
      // Renew before and after the check: taking many locks one by one
      // can take long enough for the first leases to run short.
      for (const lease of leases) await lease.renew()
      if (await blocked()) return "blocked"
      if (await isPaused({ action: PRICE_ACTION, store_id: sid }))
        return "paused"
      for (const lease of leases) await lease.renew()
      return storeSetup(req.scope).setStorePrices(sid, input.prices)
    }
    const out = await locked(0)
    if (out === "paused") {
      res.status(409).json(pausedBody(PRICE_ACTION))
      return
    }
    if (out === "blocked") {
      res.status(409).json({
        code: "price_approval_required",
        message:
          "the product is live in this store; a price change needs a price approval",
      })
      return
    }
    res.json(out)
  } catch (e) {
    sendError(res, e)
  }
}
