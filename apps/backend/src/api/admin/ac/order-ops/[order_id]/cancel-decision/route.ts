import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { checkOrderCancellable } from "../../../../../guards/paid-order-cancel"
import {
  ORDER_BUSY_CODE,
  ORDER_BUSY_MESSAGE,
  OrderBusyError,
  withOrderMoneyLock,
} from "../../../../../../lib/order-ops/order-lock"
import { resolveGovernance } from "../../../../../../lib/ops/governance-port"
import { livePurchase } from "../../../../../../lib/supplier-orders/money-guards"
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
 * Before all that, approve answers 409 `supplier_order_live` (with
 * `supplier_order_id`, `supplier_order_status`) while a supplier order is
 * submitted, uncertain, accepted or later (IR-W2-92 M1: refund + open
 * supplier purchase = paid twice); cancel it at the supplier first.
 * Unreadable supplier orders: 409 `supplier_orders_unreadable`.
 *
 * Under the order's money lock (IR-W2-70): the state read, the paid check,
 * the authorisation check, governance and the transition run inside
 * `withOrderMoneyLock` (`ac:order-money:<order>` and the order's cart keys),
 * so a Stripe webhook capture (which holds the cart key) lands either before
 * the check (then 409 `refund_required`) or after the transition. A payment
 * that is authorised but not captured (not cancelled, no `captured_at`)
 * answers 409 `payment_authorized`: approving would leave the customer's
 * authorisation open, and voiding it needs the payment provider, so the
 * operator first cancels the order in Medusa admin (locked, F-01 guarded,
 * voids the authorisation), then approves.
 * Busy: 409 `order_busy`; a locking failure before the job: 503.
 * Decline resumes the orchestration after the lock is released.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = await requireUser(req, res)
  if (!actor) return
  const order_id = routeId(req, res, "order_id")
  if (!order_id) return
  const body = parse(cancelDecisionBody, req.body, res)
  if (!body) return
  if (!(await requireStore(req, res, body.store_id))) return
  const deps = orderOpsDeps(req.scope)
  type Refusal = { status: number; body: Record<string, unknown> }
  const refuse = (status: number, b: Record<string, unknown>) => ({
    refusal: { status, body: b },
  })
  const decideLocked = async (): Promise<
    { refusal: Refusal } | { done: true }
  > => {
    const row = await deps.store.get(order_id, body.store_id)
    const target =
      body.decision === "approve" ? "cancelled" : row.recorded_status
    if (row.status !== "cancellation_requested" || !target) {
      return refuse(409, {
        code: "invalid_state",
        message: "only a cancellation request can be decided here",
      })
    }
    if (body.decision === "approve") {
      const live = await liveSupplierOrder(deps, order_id, body.store_id)
      if (live)
        return refuse(409, {
          code: live.code,
          message:
            live.code === "supplier_order_live"
              ? "A supplier order of this order is submitted or bought at the supplier; approving would refund the customer while the supplier purchase stays open. Cancel it at the supplier first, or decline the request and handle it as a return."
              : "The order's supplier orders could not be read; the cancellation is not approved.",
          supplier_order_id: live.supplier_order_id,
          supplier_order_status: live.supplier_order_status,
        })
      const check = await checkOrderCancellable(req.scope, order_id)
      if (!check.ok) {
        return refuse(409, {
          code: check.code,
          message:
            check.code === "refund_required"
              ? "The order has captured payment that is not refunded. Refund it through the governed refund flow before approving the cancellation."
              : "The order's payments could not be read; the cancellation is not approved.",
          exception_id: check.exception_id,
        })
      }
      if (await authorisedNotCaptured(req.scope, order_id))
        return refuse(409, {
          code: "payment_authorized",
          message:
            "The order has a payment that is authorised but not captured. Cancel the order in Medusa admin first (that voids the authorisation, under the order lock); approving here would leave it open.",
        })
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
        return refuse(403, {
          code: "approval_required",
          message: "approving this cancellation needs an approval",
          reasons: auth.reasons,
          approval_request_id: auth.approval_request_id,
        })
      }
      if (auth.decision === "deny") {
        return refuse(403, {
          code: "governance_denied",
          message: "governance denied approving this cancellation",
          reasons: auth.reasons,
        })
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
    return { done: true }
  }
  let started = false
  let changed = false
  let decided: { refusal: Refusal } | { done: true }
  try {
    decided = await withOrderMoneyLock(req.scope, order_id, async () => {
      started = true
      const out = await decideLocked()
      if ("done" in out) changed = true
      return out
    })
  } catch (e) {
    if (changed) {
      // The transition is stored; only releasing the lock failed.
      decided = { done: true }
    } else if (e instanceof OrderBusyError) {
      res
        .status(409)
        .json({ code: ORDER_BUSY_CODE, message: ORDER_BUSY_MESSAGE })
      return
    } else if (!started) {
      res.status(503).json({ code: "unavailable", message: "Try again later" })
      return
    } else {
      sendError(res, e)
      return
    }
  }
  if ("refusal" in decided) {
    res.status(decided.refusal.status).json(decided.refusal.body)
    return
  }
  try {
    const r =
      body.decision === "decline"
        ? await advanceOrder(deps, { order_id })
        : undefined
    res.json({
      order_ops: await deps.store.get(order_id, body.store_id),
      reason: r?.reason,
    })
  } catch (e) {
    sendError(res, e)
  }
}

/**
 * IR-W2-92 M1: a supplier order that is submitted (claimed/sent attempt),
 * uncertain, accepted or later means money already went (or is about to
 * go) to the supplier. Read under the money lock; the submission gate reads
 * order_ops before the claim and before markSent, so a claim that commits
 * after this read is refused there (order_ops is cancellation_requested or
 * cancelled). No supplier order (404) = nothing to stop. Unreadable = refuse.
 */
async function liveSupplierOrder(
  deps: ReturnType<typeof orderOpsDeps>,
  order_id: string,
  store_id: string
): Promise<{
  code: "supplier_order_live" | "supplier_orders_unreadable"
  supplier_order_id: string | null
  supplier_order_status: string | null
} | null> {
  let sos: Array<{
    id: string
    status: string
    submissions?: Array<{ state: string }>
  }>
  try {
    const trace = await deps.supplier.service.getTrace(order_id, store_id)
    sos = trace.supplier_orders as unknown as typeof sos
  } catch (e) {
    if ((e as { code?: string })?.code === "not_found") return null
    return {
      code: "supplier_orders_unreadable",
      supplier_order_id: null,
      supplier_order_status: null,
    }
  }
  const so = livePurchase(sos ?? [])
  return so
    ? {
        code: "supplier_order_live",
        supplier_order_id: so.id,
        supplier_order_status: so.status,
      }
    : null
}

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

/**
 * True when one of the order's payments is authorised and not captured:
 * not cancelled and no `captured_at` (Medusa sets it once the payment is
 * fully captured). Unreadable payments count as open (fail closed).
 */
export async function authorisedNotCaptured(
  scope: { resolve: <T = unknown>(key: string) => T },
  order_id: string
): Promise<boolean> {
  const query = scope.resolve<Query>(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "payment_collections.payments.id",
      "payment_collections.payments.captured_at",
      "payment_collections.payments.canceled_at",
    ],
    filters: { id: order_id },
  })
  for (const pc of data?.[0]?.payment_collections ?? [])
    for (const p of pc?.payments ?? []) {
      if (!p || typeof p !== "object") return true
      if (!p.canceled_at && !p.captured_at) return true
    }
  return false
}
