import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
  type OpenExceptionInput,
} from "../../lib/ops/exception-port"
import { toCents } from "../../modules/stripe-checkout/money"

/**
 * Paid-order cancellation guard (AG-015-F01, finding F-01 of the phase A
 * business simulation; commerce-operations.md sections 1, 2, 3 and 4.8).
 *
 * Medusa's POST /admin/orders/:id/cancel cancels an order and its payment
 * collection even when the captured amount cannot be refunded (our Stripe
 * provider refuses automated refunds), so customer money stayed captured on a
 * cancelled order with nothing pointing at it. Refund execution is governed
 * (`refund.execute`, level 0 by default, budget `refund`, TEST mode only) and
 * runs only through the post_purchase refund flow, never as a side effect of
 * a cancel. So a cancel of an order with captured money not yet refunded is
 * refused with 409 `refund_required` and opens one `cancellation_conflict`
 * exception for the order (deduped while open). Once the refunds cover the
 * captures, the cancel passes through to Medusa unchanged.
 */

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

export const PAID_CANCEL_REASON = "refund_required"

function cents(v: unknown): number {
  if (v === null || v === undefined) return 0
  const raw =
    typeof v === "object" && "numeric" in (v as object)
      ? (v as { numeric: unknown }).numeric
      : v
  return toCents(raw as never)
}

/**
 * Captured minus refunded, in integer minor units, over every payment of the
 * order whatever the provider: captured money is customer money however it
 * was taken. Throws when an amount cannot be read (the caller fails closed).
 */
export function unrefundedCapture(order: any): {
  captured_minor: number
  refunded_minor: number
  outstanding_minor: number
} {
  let captured = 0
  let refunded = 0
  for (const pc of order?.payment_collections ?? []) {
    for (const p of pc?.payments ?? []) {
      for (const c of p?.captures ?? []) captured += cents(c?.amount)
      for (const r of p?.refunds ?? []) refunded += cents(r?.amount)
    }
  }
  return {
    captured_minor: captured,
    refunded_minor: refunded,
    outstanding_minor: Math.max(0, captured - refunded),
  }
}

export function paidCancelException(
  order: any,
  money: ReturnType<typeof unrefundedCapture> | null
): OpenExceptionInput {
  return {
    kind: "cancellation_conflict",
    severity: "high",
    store_id: order.sales_channel_id ?? "unscoped",
    order_id: order.id,
    subject_type: "order",
    subject_id: order.id,
    dedupe_key: `order_cancel:${order.id}:${PAID_CANCEL_REASON}`,
    reason_code: money ? PAID_CANCEL_REASON : "payment_unreadable",
    evidence: money
      ? {
          currency: String(order.currency_code ?? "").toLowerCase(),
          captured_minor: money.captured_minor,
          refunded_minor: money.refunded_minor,
          outstanding_minor: money.outstanding_minor,
        }
      : { payment: "unreadable" },
    responsible_role: "operator",
    recommended_action: "refund_capture_then_cancel",
    retry_eligible: false,
    approval_required: true,
  }
}

export async function refusePaidOrderCancel(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const orderId = req.params.id
  if (!orderId) return next()
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "status",
      "canceled_at",
      "currency_code",
      "sales_channel_id",
      "payment_collections.payments.captures.amount",
      "payment_collections.payments.refunds.amount",
    ],
    filters: { id: orderId },
  })
  const order = data[0]
  // Unknown or already cancelled: Medusa answers as it always does.
  if (!order || order.status === "canceled" || order.canceled_at) return next()

  let money: ReturnType<typeof unrefundedCapture> | null
  try {
    money = unrefundedCapture(order)
  } catch {
    money = null
  }
  if (money && money.outstanding_minor === 0) return next()

  const exceptions = req.scope.resolve<ExceptionPort>(EXCEPTION_PORT_KEY)
  const opened = await exceptions.open(paidCancelException(order, money))
  res.status(409).json({
    code: money ? PAID_CANCEL_REASON : "payment_unreadable",
    message: money
      ? "The order has captured payment that is not refunded. Refund it through the governed refund flow before cancelling."
      : "The order's payments could not be read; the cancel is refused.",
    exception_id: opened.id,
  })
}
