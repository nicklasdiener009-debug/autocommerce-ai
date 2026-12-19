import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import { withOrderMoneyLock } from "../../../../../lib/order-ops/order-lock"
import {
  SELF_SERVICE_ACTOR_ID,
  planReturn,
  returnKey,
  withdrawalBody,
} from "../../../../../lib/self-service"
import { sendWithdrawalAck } from "../../../../../modules/notifications/customer-container"
import { createReturn } from "../../../../../workflows/post-purchase/flows"
import { begin, parseBody, proven, readReturnState } from "../shared"

/**
 * POST /store/ac/self-service/withdrawal-request (B162-04a).
 * The "Widerruf bestätigen" / "Herroeping bevestigen" step of the online
 * withdrawal function (§ 356a BGB; Art. 11a Directive 2011/83/EU as amended
 * by Directive (EU) 2023/2673). Once the order is proven, the statement is
 * received: the answer is always 202 with the receipt time, and the
 * acknowledgement e-mail (content + date and time) goes out at once.
 * A return request is opened under the order's money lock like
 * return-request (reason changed_mind: a withdrawal needs no reason). If it
 * cannot be opened (already requested, order busy, workflow refusal) the
 * statement still stands and an admin follows up from the log line; code
 * never decides whether the withdrawal is in time (returns.ts header).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(withdrawalBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  const received_at = new Date().toISOString()

  let return_request_id: string | null = null
  let return_outcome = "created"
  let items: {
    order_line_id: string
    title: string
    variant_title: string | null
    quantity: number
  }[] = []
  let lines: { order_line_id: string; quantity: number }[] | undefined
  try {
    await withOrderMoneyLock(req.scope, order.order_id, async () => {
      const state = await readReturnState(req.scope, ctx.store, order.order_id)
      items = state.items
      const plan = planReturn(state.items, state.returns, body.lines)
      if (!plan.ok) {
        return_outcome = plan.code
        return
      }
      lines = plan.lines
      const saved = await createReturn(req.scope, {
        store_id: ctx.store,
        order_id: order.order_id,
        lines: plan.lines,
        reason_code: "changed_mind",
        idempotency_key: returnKey(order.order_id, plan.lines, "changed_mind"),
        actor: {
          type: "system",
          id: `${SELF_SERVICE_ACTOR_ID}:${order.identity}`,
        },
      })
      return_request_id = saved.return_request.id
    })
  } catch (e) {
    const x = e as { code?: unknown } | null
    return_outcome = typeof x?.code === "string" ? x.code : "return_failed"
  }
  if (!items.length) {
    try {
      items = (await readReturnState(req.scope, ctx.store, order.order_id))
        .items
    } catch {
      items = []
    }
  }

  const chosen = new Map(
    (lines ?? body.lines ?? []).map((l) => [l.order_line_id, l.quantity])
  )
  const described = items
    .filter((i) => !chosen.size || chosen.has(i.order_line_id))
    .map((i) => {
      const q = chosen.get(i.order_line_id) ?? i.quantity
      const t = i.variant_title ? `${i.title} (${i.variant_title})` : i.title
      return `${q} x ${t}`
    })
  const ack = await sendWithdrawalAck(req.scope as never, {
    store_id: ctx.store,
    order_id: order.order_id,
    display_id: body.order.display_id,
    address: body.order.email,
    locale: body.language === "de" ? "de-DE" : "nl-NL",
    name: body.name,
    received_at,
    items: described,
  })

  const log = return_request_id ? ctx.logger.info : ctx.logger.warn
  log.call(
    ctx.logger,
    formatLog("self-service", "withdrawal.received", {
      store_id: ctx.store,
      order_id: order.order_id,
      identity: order.identity,
      received_at,
      return_request_id: return_request_id ?? "none",
      return_outcome,
      ack,
    })
  )
  res.status(202).json({
    status: "received",
    received_at,
    return_request_id,
    acknowledgement: ack === "sent" ? "sent" : "pending",
  })
}
