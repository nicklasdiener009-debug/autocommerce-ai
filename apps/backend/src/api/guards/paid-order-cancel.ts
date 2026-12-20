import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
  type OpenExceptionInput,
} from "../../lib/ops/exception-port"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"
import { majorToMinor } from "../../lib/finance/medusa-facts"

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
 * captures, the cancel passes through to Medusa unchanged. Refunds are
 * Medusa's plus our succeeded post_purchase refunds (B185-03), read
 * fail-closed.
 *
 * Any future code path that cancels an order (job, workflow, agent action,
 * another route) must call `checkOrderCancellable` first: this guard only
 * covers the HTTP route, and nothing else in the repo calls
 * cancelOrderWorkflow today (IR-W2-17 F4).
 *
 * Accepted residual risk (IR-W2-17 F3, lead decision): the check reads the
 * payments and then hands over to Medusa's cancel. A capture that lands in
 * between (a webhook) can still leave a cancelled order with an unrefunded
 * capture; recon-v1 is the backstop.
 *
 * The exception stays open after a later refund and cancel; the operator
 * resolves it by hand (IR-W2-17 F7).
 */

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

export const PAID_CANCEL_REASON = "refund_required"

/** Exact minor units in the order's currency; throws when unreadable (caller fails closed). */
function minor(v: unknown, currency: string): number {
  if (v === null || v === undefined) return 0
  const raw =
    typeof v === "object" && "numeric" in (v as object)
      ? (v as { numeric: unknown }).numeric
      : v
  const n = majorToMinor(raw, currency)
  if (n === null)
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "amount_unreadable")
  return n
}

/**
 * Captured minus refunded, in the order currency's minor units (JPY has
 * exponent 0, EUR 2), over every payment of the
 * order whatever the provider: captured money is customer money however it
 * was taken. Throws when an amount cannot be read (the caller fails closed).
 */
export function unrefundedCapture(order: any): {
  captured_minor: number
  refunded_minor: number
  outstanding_minor: number
} {
  const currency = String(order?.currency_code ?? "").toLowerCase()
  let captured = 0
  let refunded = 0
  for (const pc of order?.payment_collections ?? []) {
    for (const p of pc?.payments ?? []) {
      for (const c of p?.captures ?? []) captured += minor(c?.amount, currency)
      for (const r of p?.refunds ?? []) refunded += minor(r?.amount, currency)
    }
  }
  return {
    captured_minor: captured,
    refunded_minor: refunded,
    outstanding_minor: Math.max(0, captured - refunded),
  }
}

/**
 * B185-03: adds the refunds our post_purchase flow made at Stripe. They are
 * never written to Medusa (the provider's refundPayment stays disabled), so
 * without this a fully refunded order could never be cancelled. Medusa
 * refunds of our provider are always 0, so nothing is counted twice.
 */
export function withOwnRefunds(
  money: ReturnType<typeof unrefundedCapture>,
  own_minor: number
): ReturnType<typeof unrefundedCapture> {
  if (!Number.isSafeInteger(own_minor) || own_minor < 0)
    throw new Error("own refunds unreadable")
  const refunded = money.refunded_minor + own_minor
  return {
    captured_minor: money.captured_minor,
    refunded_minor: refunded,
    outstanding_minor: Math.max(0, money.captured_minor - refunded),
  }
}

export function paidCancelException(
  order: any,
  money: ReturnType<typeof unrefundedCapture> | null
): OpenExceptionInput {
  const reason = money ? PAID_CANCEL_REASON : "payment_unreadable"
  return {
    kind: "cancellation_conflict",
    severity: "high",
    store_id: order.sales_channel_id ?? "unscoped",
    order_id: order.id,
    subject_type: "order",
    subject_id: order.id,
    dedupe_key: `order_cancel:${order.id}:${reason}`,
    reason_code: reason,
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

type Resolver = { resolve: <T = unknown>(key: string) => T }

export type CancelCheck =
  | { ok: true }
  | {
      ok: false
      code: typeof PAID_CANCEL_REASON | "payment_unreadable"
      exception_id: string
    }

/**
 * The cancellation check every order-cancel path must call (F4). Reads the
 * order's payments; when captured money is not fully refunded, or the
 * payments cannot be read, opens the cancellation_conflict exception and
 * answers not ok. Unknown and already cancelled orders answer ok, so the
 * caller's own handling applies.
 */
export async function checkOrderCancellable(
  scope: Resolver,
  orderId: string
): Promise<CancelCheck> {
  const query = scope.resolve<Query>(ContainerRegistrationKeys.QUERY)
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
  if (!order || order.status === "canceled" || order.canceled_at)
    return { ok: true }

  let money: ReturnType<typeof unrefundedCapture> | null
  try {
    money = withOwnRefunds(
      unrefundedCapture(order),
      await scope
        .resolve<{
          succeededRefundMinor(o: string, c: string): Promise<number>
        }>(POST_PURCHASE_MODULE)
        .succeededRefundMinor(
          order.id,
          String(order.currency_code ?? "").toLowerCase()
        )
    )
  } catch {
    money = null
  }
  if (money && money.outstanding_minor === 0) return { ok: true }

  const exceptions = scope.resolve<ExceptionPort>(EXCEPTION_PORT_KEY)
  const opened = await exceptions.open(paidCancelException(order, money))
  return {
    ok: false,
    code: money ? PAID_CANCEL_REASON : "payment_unreadable",
    exception_id: opened.id,
  }
}

const MESSAGES = {
  [PAID_CANCEL_REASON]:
    "The order has captured payment that is not refunded. Refund it through the governed refund flow before cancelling.",
  payment_unreadable:
    "The order's payments could not be read; the cancel is refused.",
} as const

export async function refusePaidOrderCancel(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const orderId = req.params.id
  if (!orderId) return next()
  const check = await checkOrderCancellable(
    req.scope as unknown as Resolver,
    orderId
  )
  if (check.ok) return next()
  res.status(409).json({
    code: check.code,
    message: MESSAGES[check.code],
    exception_id: check.exception_id,
  })
}

/**
 * True for POST /admin/orders/:id/cancel as Express routes it (IR-W2-103 H1):
 * Medusa's router is case-insensitive and ignores one trailing slash, so this
 * check must be too, or /admin/ORDERS/:id/CANCEL would skip the guard.
 */
export function isAdminOrderCancelPath(url: string | undefined): boolean {
  return /^\/admin\/orders\/[^/]+\/cancel\/?$/i.test(
    String(url ?? "").split("?")[0]
  )
}
