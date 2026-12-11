import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { verifyOrderAccess } from "../../../../../../lib/support/identity"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  identityDeps,
  pathId,
  privacy,
  privacyActor,
  sendError,
  storeScope,
  verifyBody,
} from "../../shared"

/**
 * POST /admin/ac/privacy-requests/:id/verify {order_ref, token}: checks the
 * requester's guest order reference and token through order_access
 * (contract 5.2). The answer says only whether it verified, never why not;
 * the token is neither stored nor echoed.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  const body = parse(verifyBody, req.body, res)
  if (!body) return
  try {
    // 404 for another store's request before any token check.
    await privacy(req).getRequest(store, id)
    const r = await verifyOrderAccess(identityDeps(req), body, store)
    const request = await privacy(req).recordVerification(
      store,
      id,
      r.verified
        ? { verified: true, order_id: r.order_id }
        : { verified: false },
      privacyActor(req)
    )
    res.json({ verified: r.verified, request })
  } catch (e) {
    sendError(res, e)
  }
}
