import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { checkOrderCancellable } from "../../../../../guards/paid-order-cancel"
import { resolveGovernance } from "../../../../../../lib/ops/governance-port"
import { orderOpsDeps } from "../../../../../../workflows/order-ops/deps"
import { advanceOrder } from "../../../../../../workflows/order-ops/flows"
import {
  cancelDecisionBody,
  parse,
  requireStore,
  requireUser,
  routeId,
  sendError,
} from "../../shared"

/**
 * POST /admin/ac/order-ops/:order_id/cancel-decision {store_id, decision:
 * approve | decline, reason_code} (admin user). Decides a customer's
 * self-service cancellation request (order_ops `cancellation_requested`):
 * - decline: back to the state recorded when the request came in, then the
 *   orchestration continues (supplier submission resumes).
 * - approve: order_ops `cancelled` (admin-only transition, audited with the
 *   admin and reason). It never cancels the Medusa order and never refunds;
 *   a refund still goes through the governed refund routes.
 * Approving first runs the paid-order check (F-01): captured money that is
 * not refunded answers 409 `refund_required` (or `payment_unreadable`) and
 * opens a cancellation_conflict exception; refund through the governed
 * refund flow first. Then governance `order.cancel` decides (403
 * `approval_required` with the approval request, or `governance_denied`);
 * a second person's approval comes back as `approval_id`.
 * 409 `invalid_state` unless the order is `cancellation_requested`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const body = parse(cancelDecisionBody, req.body, res)
  if (!body) return
  if (!(await requireStore(req, res, body.store_id))) return
  try {
    const deps = orderOpsDeps(req.scope)
    const row = await deps.store.get(order_id, body.store_id)
    const target =
      body.decision === "approve" ? "cancelled" : row.recorded_status
    if (row.status !== "cancellation_requested" || !target) {
      res.status(409).json({
        code: "invalid_state",
        message: "only a cancellation request can be decided here",
      })
      return
    }
    if (body.decision === "approve") {
      const check = await checkOrderCancellable(req.scope, order_id)
      if (!check.ok) {
        res.status(409).json({
          code: check.code,
          message:
            check.code === "refund_required"
              ? "The order has captured payment that is not refunded. Refund it through the governed refund flow before approving the cancellation."
              : "The order's payments could not be read; the cancellation is not approved.",
          exception_id: check.exception_id,
        })
        return
      }
      let auth: Awaited<
        ReturnType<ReturnType<typeof resolveGovernance>["authorize"]>
      >
      try {
        auth = await resolveGovernance(req.scope).authorize({
          actor,
          action: "order.cancel",
          store_id: body.store_id,
          market: null,
          resource: { type: "order", id: order_id },
          effect_mode: "live",
          data_observed_at: new Date().toISOString(),
          params: { order_id, reason_code: body.reason_code },
          risk: "medium",
          approval_id: body.approval_id,
          idempotency_key: `order_cancel:${order_id}:${body.approval_id ?? "direct"}`,
        })
      } catch {
        auth = {
          decision: "deny",
          policy_version: "unavailable",
          reasons: ["governance_unavailable"],
        }
      }
      if (auth.decision === "require_approval") {
        res.status(403).json({
          code: "approval_required",
          message: "approving this cancellation needs an approval",
          reasons: auth.reasons,
          approval_request_id: auth.approval_request_id,
        })
        return
      }
      if (auth.decision === "deny") {
        res.status(403).json({
          code: "governance_denied",
          message: "governance denied approving this cancellation",
          reasons: auth.reasons,
        })
        return
      }
    }
    await deps.store.transition({
      order_id,
      store_id: body.store_id,
      expected_from: row.status,
      path: [target],
      actor,
      reason_code: `cancel_${body.decision}:${body.reason_code}`.slice(0, 120),
    })
    const r =
      body.decision === "decline"
        ? await advanceOrder(deps, { order_id, actor })
        : undefined
    res.json({
      order_ops: await deps.store.get(order_id, body.store_id),
      reason: r?.reason,
    })
  } catch (e) {
    sendError(res, e)
  }
}
