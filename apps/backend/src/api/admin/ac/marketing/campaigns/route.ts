import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  campaignBody,
  campaignsQuery,
  marketing,
  parse,
  run,
  sendError,
  storeScope,
} from "../shared"
import { defaultAdapterId } from "../../../../../workflows/marketing-ops/flows"

/** GET /admin/ac/marketing/campaigns[?status&plan_id&limit&offset]: the store's campaigns. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const q = parse(campaignsQuery, req.query, res)
  if (!q) return
  try {
    res.json({
      ...(await marketing(req).findCampaigns(
        store,
        { status: q.status ? [q.status] : undefined, plan_id: q.plan_id },
        { limit: q.limit, offset: q.offset }
      )),
      limit: q.limit,
      offset: q.offset,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/** POST /admin/ac/marketing/campaigns: a draft campaign on the channel's mock adapter. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  await run(
    req,
    res,
    { body: campaignBody, status: 201 },
    async (ctx, body) => {
      const r = await marketing(req).createCampaign(
        ctx.store_id,
        { ...body, adapter_id: defaultAdapterId(body.channel) },
        ctx.actor
      )
      return { campaign: r.campaign, created: r.created }
    }
  )
}
