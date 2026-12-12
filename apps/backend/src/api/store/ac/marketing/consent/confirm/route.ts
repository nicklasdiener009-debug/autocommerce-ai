import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../../lib/log"
import {
  SELF_SERVICE_ACTOR_ID,
  confirmBody,
} from "../../../../../../lib/self-service"
import { confirmFlow } from "../../../../../../workflows/marketing-ops/flows"
import { begin } from "../../../self-service/shared"

/** One answer for every failed link (expired and invalid are one state, SEC-0915-21). */
export const INVALID_LINK = {
  code: "invalid_link",
  message: "this confirmation link is not valid",
}

/**
 * POST /store/ac/marketing/consent/confirm {store_id, subject_key, token}
 * (commerce-operations.md 8.4 and 15). `store_id` must be the key's store.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const parsed = confirmBody.safeParse(req.body ?? {})
  if (!parsed.success || parsed.data.store_id !== ctx.store) {
    res.status(400).json(INVALID_LINK)
    return
  }
  try {
    await confirmFlow(
      {
        container: req.scope as any,
        store_id: ctx.store,
        actor: { type: "system", id: SELF_SERVICE_ACTOR_ID },
      },
      { subject_key: parsed.data.subject_key, token: parsed.data.token }
    )
  } catch (e) {
    if ((e as { status?: unknown })?.status === 400) {
      res.status(400).json(INVALID_LINK)
      return
    }
    throw e
  }
  ctx.logger.info(
    formatLog("self-service", "consent.confirmed", { store_id: ctx.store })
  )
  res.status(200).json({ status: "confirmed" })
}
