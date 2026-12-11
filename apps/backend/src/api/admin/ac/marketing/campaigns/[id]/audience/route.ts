import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { audienceBody, pathId, run } from "../../../shared"
import { setAudienceFlow } from "../../../../../../../workflows/marketing-ops/flows"

/** POST /admin/ac/marketing/campaigns/:id/audience: e-mail audience after the consent and suppression check. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = pathId(req, res)
  if (!id) return
  await run(req, res, { body: audienceBody }, async (ctx, body) => {
    const c = await setAudienceFlow(ctx, id, body.subject_keys)
    const { eligible: _eligible, ...audience } = (c.audience ?? {}) as Record<
      string,
      unknown
    >
    return { campaign_id: c.id, audience }
  })
}
