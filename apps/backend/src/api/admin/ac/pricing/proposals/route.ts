import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { createProposalBody } from "../../../../../modules/pricing/rules"
import { proposePrice } from "../../../../../workflows/pricing/propose"
import {
  pricingService,
  resolveStorePrices,
} from "../../../../../workflows/pricing/store-prices"
import { parse, proposalsQuery, requireUser, sendError } from "../shared"

/** GET /admin/ac/pricing/proposals?store_id&variant_id&status&limit&offset */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const q = parse(proposalsQuery, req.query, res)
  if (!q) return
  try {
    await resolveStorePrices(req.scope).store(q.store_id)
    res.json({
      proposals: await pricingService(req.scope).listProposals(q),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * POST /admin/ac/pricing/proposals (admin user): a proposal from
 * `recommendPrice` (`mode: "recommendation"`) or an admin's price
 * (`mode: "admin"`), with cost model, rule set and evidence. 201 with the
 * proposal and its preview (200 for a repeat of the same idempotency key);
 * 409 when the rules give no change or the price breaks a rule (with reason
 * codes and preview), 409 `store_price_missing`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const body = parse(createProposalBody, req.body, res)
  if (!body) return
  try {
    const r = await proposePrice(req.scope, body, actor)
    res.status(r.created ? 201 : 200).json(r)
  } catch (e) {
    sendError(res, e)
  }
}
