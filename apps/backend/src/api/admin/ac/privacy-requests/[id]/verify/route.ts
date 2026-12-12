import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { emailHash } from "../../../../../../lib/support-intake/email"
import { checkOrderToken } from "../../../../../../lib/support-intake/requester"
import { notFound, parse } from "../../../lifecycle/shared"
import {
  hashReady,
  pathId,
  privacy,
  privacyActor,
  requesterDeps,
  requireUser,
  sendError,
  storeScope,
  verifyBody,
} from "../../shared"

/**
 * POST /admin/ac/privacy-requests/:id/verify {order_ref, token}: checks the
 * requester's guest order reference and token through order_access
 * (contract 5.2). It verifies only when the order's e-mail address matches
 * the request's contact address (review IR-W2-01 HIGH-1). The answer says
 * only whether it verified, never which part failed; the token is neither
 * stored nor echoed.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // Human admins only: a secret API key gets 403 (SEC-0915-23).
  if (!(await requireUser(req, res))) return
  const store = await storeScope(req, res)
  if (!store) return
  const id = pathId(req.params.id)
  if (!id) return notFound(res, "privacy request")
  const body = parse(verifyBody, req.body, res)
  if (!body) return
  if (!hashReady(res)) return
  try {
    // 404 for another store's request before any token check.
    await privacy(req).getRequest(store, id)
    const check = await checkOrderToken(
      requesterDeps(req),
      body,
      store,
      emailHash
    )
    const request = await privacy(req).recordVerification(
      store,
      id,
      check,
      privacyActor(req)
    )
    res.json({ verified: request.status === "verified", request })
  } catch (e) {
    sendError(res, e)
  }
}
