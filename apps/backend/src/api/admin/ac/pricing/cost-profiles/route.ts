import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { costProfileBody } from "../../../../../modules/pricing/rules"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../workflows/pricing/store-prices"
import { observationsQuery, parse, requireUser, sendError } from "../shared"

/**
 * GET /admin/ac/pricing/cost-profiles?store_id&limit — the store's pricing
 * cost profiles, newest first (the newest one counts).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(observationsQuery.omit({ variant_id: true }), req.query, res)
  if (!q) return
  try {
    await resolveStorePrices(req.scope).store(q.store_id)
    res.json({
      cost_profiles: await pricingService(req.scope).listCostProfiles(q),
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/pricing/cost-profiles (admin user): a new cost profile of a
 * store (server configuration, SEC-W2-01): rule set, shipping and the other
 * non-supplier cost components, payment fee schedule. Market and currency
 * come from the store. Insert only; proposals copy the newest profile and
 * bind its hash into the approval.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(costProfileBody, req.body, res)
  if (!body) return
  try {
    const store = await resolveStorePrices(req.scope).store(body.store_id)
    const r = body.rule_set
    if (
      (r.store_id !== undefined && r.store_id !== store.id) ||
      (r.market !== undefined && r.market !== store.market) ||
      (r.currency !== undefined && r.currency !== store.currency)
    ) {
      res.status(400).json({
        code: "invalid_request",
        message: "the rule set is scoped to another store, market or currency",
      })
      return
    }
    res.status(201).json({
      cost_profile: await pricingService(req.scope).addCostProfile({
        store_id: store.id,
        market: store.market,
        currency: store.currency,
        rule_set: body.rule_set,
        components: body.components,
        fee_schedule: body.fee_schedule,
        entered_by: actor.id,
      }),
    })
  } catch (e) {
    sendError(res, e)
  }
}
