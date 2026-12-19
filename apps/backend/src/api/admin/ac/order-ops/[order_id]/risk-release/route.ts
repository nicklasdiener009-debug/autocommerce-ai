import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { PostPurchaseError } from "../../../../../../lib/post-purchase/errors"
import { orderOpsDeps } from "../../../../../../workflows/order-ops/deps"
import { advanceOrder } from "../../../../../../workflows/order-ops/flows"
import {
  authorizeRiskRelease,
  latestRiskAssessment,
} from "../../../../../../workflows/post-purchase/flows"
import {
  ROUTE_ID,
  parse,
  requireStore,
  requireUser,
  routeId,
  sendError,
} from "../../shared"

const releaseBody = z.strictObject({
  store_id: z.string().regex(ROUTE_ID),
  /** The owner's approved order.risk_release request; omitted = request one. */
  approval_id: z.string().regex(ROUTE_ID).optional(),
})

/**
 * POST /admin/ac/order-ops/:order_id/risk-release {store_id, approval_id?}
 * (B135-03). Releases an order held in `risk_review` through the approvals
 * flow: governance action `order.risk_release` (always an owner approval).
 * Without an approved approval it answers 403 `approval_required` with the
 * pending request id and changes nothing. With one, the order goes back to
 * `eligibility_pending` (recorded as the admin) and continues. Payment is
 * untouched: the order was paid and captured before screening.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const body = parse(releaseBody, req.body, res)
  if (!body) return
  if (!(await requireStore(req, res, body.store_id))) return
  try {
    const deps = orderOpsDeps(req.scope)
    const row = await deps.store.get(order_id, body.store_id)
    if (row.status !== "risk_review") {
      res.status(409).json({
        code: "invalid_state",
        message: "only an order held for risk review can be released",
      })
      return
    }
    const assessment = await latestRiskAssessment(req.scope, {
      order_id,
      store_id: body.store_id,
    })
    const auth = await authorizeRiskRelease(req.scope, {
      assessment,
      actor,
      approval_id: body.approval_id,
    })
    if (auth.decision !== "allow") {
      res.status(403).json(
        auth.decision === "require_approval"
          ? {
              code: "approval_required",
              message: "releasing this order needs an owner approval",
              approval_request_id: auth.approval_request_id,
            }
          : {
              code: "governance_denied",
              message: "governance denied the release",
              reasons: auth.reasons,
            }
      )
      return
    }
    await deps.store.transition({
      order_id,
      store_id: body.store_id,
      expected_from: "risk_review",
      path: ["eligibility_pending"],
      actor,
      reason_code: "risk_released_by_admin",
    })
    const r = await advanceOrder(deps, { order_id })
    res.json({
      order_ops: await deps.store.get(order_id, body.store_id),
      reason: r.reason,
    })
  } catch (e) {
    if (e instanceof PostPurchaseError) {
      res.status(e.status).json({ code: e.code, message: e.message })
      return
    }
    sendError(res, e)
  }
}
