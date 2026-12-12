import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { SUBJECT_KEY } from "../../../../../../lib/marketing-ops/consent"
import { verifyUnsubscribeToken } from "../../../../../../lib/marketing-ops/unsubscribe-link"
import { MarketingOpsError } from "../../../../../../modules/marketing-ops/errors"
import { unsubscribeFlow } from "../../../../../../workflows/marketing-ops/flows"

/**
 * POST /store/ac/marketing/consent/unsubscribe?store_id&subject_key&token
 * RFC 8058 one-click target of the List-Unsubscribe header (the mail client
 * posts `List-Unsubscribe=One-Click` as the body). The signed token proves
 * the link came from our mail; it reuses unsubscribeFlow (suppress and
 * withdraw in one step). Every failure answers the same 400.
 */
const query = z.object({
  store_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  subject_key: z.string().regex(SUBJECT_KEY),
  token: z.string().length(43),
})

const FAILED = {
  code: "unsubscribe_failed",
  message: "this unsubscribe link is not valid",
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const parsed = query.safeParse(req.query)
  const channels: string[] =
    (req as { publishable_key_context?: { sales_channel_ids?: string[] } })
      .publishable_key_context?.sales_channel_ids ?? []
  if (
    parsed.success &&
    channels.includes(parsed.data.store_id) &&
    verifyUnsubscribeToken(
      parsed.data.store_id,
      parsed.data.subject_key,
      parsed.data.token
    )
  ) {
    try {
      await unsubscribeFlow(
        {
          container: req.scope,
          store_id: parsed.data.store_id,
          actor: { type: "system", id: "unsubscribe_link" },
        },
        { subject_key: parsed.data.subject_key, source: "unsubscribe_link" }
      )
      res.status(200).json({ status: "unsubscribed" })
      return
    } catch (e) {
      if (!(e instanceof MarketingOpsError)) throw e
      if (e.status !== 400) {
        res.status(e.status).json({ code: e.code, message: e.message })
        return
      }
    }
  }
  res.status(400).json(FAILED)
}
