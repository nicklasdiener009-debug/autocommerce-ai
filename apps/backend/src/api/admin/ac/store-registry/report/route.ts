import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import {
  CONVERSION_ROUNDINGS,
  SUPPORTED_CURRENCIES,
} from "../../../../../lib/currency"
import {
  crossStoreReport,
  type StoreFigure,
} from "../../../../../lib/store-registry"
import {
  registry,
  storeFigure,
  storeView,
} from "../../../../../workflows/store-registry"
import { parse, sendError } from "../shared"

const body = z.strictObject({
  reporting_currency: z
    .enum(SUPPORTED_CURRENCIES as [string, ...string[]])
    .default("eur"),
  /** Exchange rates to convert with (untrusted data, validated per rate); none = only same-currency stores compare. */
  rates: z.array(z.unknown()).max(100).default([]),
  max_age_s: z
    .number()
    .int()
    .min(0)
    .max(30 * 86400)
    .default(86400),
  rounding: z.enum(CONVERSION_ROUNDINGS).default("round_half_up"),
  store_ids: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
    .min(1)
    .max(50)
    .optional(),
})

/**
 * POST /admin/ac/store-registry/report: revenue and order count per store from
 * Medusa orders, compared in one reporting currency (same currency as is,
 * otherwise converted with a labelled rate; no or stale rate = unknown and
 * left out of the total). Reads only.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(body, req.body, res)
  if (!q) return
  try {
    let ids = q.store_ids
    if (!ids) {
      ids = []
      for (let offset = 0; ; offset += 100) {
        const { entries, count } = await registry(req.scope).listEntries({
          limit: 100,
          offset,
        })
        ids.push(...entries.map((e) => e.store_id))
        if (!entries.length || ids.length >= count) break
      }
    }
    const figures: StoreFigure[] = []
    for (const id of ids) {
      const { entry, profile } = await storeView(req.scope, id)
      figures.push(await storeFigure(req.scope, entry, profile))
    }
    res.json(
      crossStoreReport(figures, {
        reporting_currency: q.reporting_currency,
        rates: q.rates,
        now: new Date(),
        max_age_s: q.max_age_s,
        rounding: q.rounding,
      })
    )
  } catch (e) {
    sendError(res, e)
  }
}
