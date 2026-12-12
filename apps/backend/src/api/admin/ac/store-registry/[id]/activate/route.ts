import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { activateStore } from "../../../../../../workflows/store-registry"
import { parse, pathId, requireUser, routeId, sendError } from "../../shared"

const body = z.strictObject({
  idempotency_key: routeId,
  approval_id: routeId.optional(),
})

/**
 * POST /admin/ac/store-registry/:id/activate {idempotency_key, approval_id?} (admin
 * user): `store.activate` through governance (level 0 until an owner
 * decision). 200 on `allow`; 403 `governance_denied` or
 * `approval_required` (with `approval_request_id`) otherwise, nothing changed.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const id = pathId(req, res)
  if (!id) return
  const b = parse(body, req.body, res)
  if (!b) return
  try {
    const r = await activateStore(req.scope, { store_id: id, actor, ...b })
    if (r.outcome === "deny")
      return void res.status(403).json({
        code: "governance_denied",
        message: "store.activate was denied",
        reasons: r.reasons,
        policy_version: r.policy_version,
      })
    if (r.outcome === "require_approval")
      return void res.status(403).json({
        code: "approval_required",
        message: "store.activate needs an approval",
        reasons: r.reasons,
        approval_request_id: r.approval_request_id,
        policy_version: r.policy_version,
      })
    res.json({ store: r.entry, changed: r.changed })
  } catch (e) {
    sendError(res, e)
  }
}
