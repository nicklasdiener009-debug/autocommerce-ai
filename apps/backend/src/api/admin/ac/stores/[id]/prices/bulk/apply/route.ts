import { createHash } from "node:crypto"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  type ProductLease,
  withProductLock,
} from "../../../../../../../../lib/launch/publish/publish"
import { formatLog } from "../../../../../../../../lib/log"
import {
  pauseCheck,
  pausedBody,
} from "../../../../../../../../lib/ops/pause-guard"
import { PricingError } from "../../../../../../../../modules/pricing/errors"
import { storeSetup } from "../../../../../../../../modules/store-launch/setup"
import { previewBulkPrices } from "../../../../../../../../workflows/pricing/bulk-prices"
import { ROUTE_ID, notFound, parse } from "../../../../../lifecycle/shared"
import {
  launchDeps,
  requireUser,
  sendError,
} from "../../../../../launch/shared"
import { bodyRows, bulkBody, liveCheck } from "../shared"

const PRICE_ACTION = "price.apply"

/**
 * POST /admin/ac/stores/:id/prices/bulk/apply {text | rows} (B148-05).
 * Never trusts a preview: under the publication lock of every product in the
 * body (id order, as POST .../prices) the rows are judged again and ONLY the
 * rows that pass the margin floor now are written; every other row is
 * returned with its status and left unchanged. A person's act (API key 403);
 * a governance pause of price.apply answers 409 `paused` and writes nothing.
 * Each apply writes one audit line `pricing bulk_price.applied` (actor,
 * store, counts, batch hash, request id) and returns the same audit record.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const sid = req.params.id ?? ""
  if (!ROUTE_ID.test(sid)) return notFound(res, "store")
  const actor = await requireUser(req, res)
  if (!actor) return
  const input = parse(bulkBody, req.body, res)
  if (!input) return
  const rows = bodyRows(input)
  if (!Array.isArray(rows)) {
    res.status(400).json(rows)
    return
  }
  try {
    const deps = launchDeps(req)
    const store = await deps.stores.getStore(sid)
    const isLive = liveCheck(req, sid, store.sales_channel_id ?? null)
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const skus = [...new Set(rows.map((r) => String(r.sku).trim()))]
    const { data: variants } = await query.graph({
      entity: "variant",
      fields: ["id", "product_id"],
      filters: { sku: skus },
    })
    const ids = [
      ...new Set(
        (variants as any[]).map((v) => v.product_id).filter(Boolean) as string[]
      ),
    ].sort()
    const leases: ProductLease[] = []
    const isPaused = pauseCheck(req.scope)
    const locked = async (i: number): Promise<"paused" | object> => {
      if (i < ids.length)
        return withProductLock(deps.lock, ids[i], (lease) => {
          leases.push(lease)
          return locked(i + 1)
        })
      for (const lease of leases) await lease.renew()
      const judged = await previewBulkPrices(req.scope, {
        store_id: sid,
        rows,
        isLive,
      })
      if (await isPaused({ action: PRICE_ACTION, store_id: sid }))
        return "paused"
      const passing = judged.rows.filter(
        (r) => r.status === "pass" && r.variant_id && r.new_minor
      )
      for (const lease of leases) await lease.renew()
      const written = passing.length
        ? await storeSetup(req.scope).setStorePrices(
            sid,
            passing.map((r) => ({
              variant_id: r.variant_id as string,
              amount: r.new_minor as number,
              currency: "eur",
            }))
          )
        : null
      const audit = {
        event: "bulk_price.applied",
        store_id: sid,
        actor_id: actor.actor_id,
        applied: passing.length,
        skipped: judged.rows.length - passing.length,
        batch: createHash("sha256")
          .update(
            JSON.stringify(
              passing.map((r) => [r.variant_id, r.current_minor, r.new_minor])
            )
          )
          .digest("hex")
          .slice(0, 32),
        at: new Date().toISOString(),
      }
      req.scope.resolve(ContainerRegistrationKeys.LOGGER).warn(
        formatLog("pricing", "bulk_price.applied", {
          store_id: audit.store_id,
          actor_id: audit.actor_id,
          applied: audit.applied,
          skipped: audit.skipped,
          batch: audit.batch,
        })
      )
      return {
        applied: passing,
        skipped: judged.rows.filter((r) => !passing.includes(r)),
        created: (written as any)?.created ?? 0,
        updated: (written as any)?.updated ?? 0,
        audit,
      }
    }
    const out = await locked(0)
    if (out === "paused") {
      res.status(409).json(pausedBody(PRICE_ACTION))
      return
    }
    res.json(out)
  } catch (e) {
    if (e instanceof PricingError) {
      res.status(e.status).json({ code: e.code, message: e.message })
      return
    }
    sendError(res, e)
  }
}
