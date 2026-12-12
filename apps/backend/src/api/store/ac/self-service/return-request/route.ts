import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import {
  ORDER_BUSY_CODE,
  ORDER_BUSY_MESSAGE,
  OrderBusyError,
  withOrderMoneyLock,
} from "../../../../../lib/order-ops/order-lock"
import {
  NOT_FOUND,
  SELF_SERVICE_ACTOR_ID,
  planReturn,
  returnBody,
  returnKey,
} from "../../../../../lib/self-service"
import { createReturn } from "../../../../../workflows/post-purchase/flows"
import { begin, parseBody, proven, readReturnState } from "../shared"

const MESSAGES: Record<string, string> = {
  line_not_in_order: "a returned line is not part of the order",
  quantity_exceeds_order: "a returned quantity is more than was ordered",
  return_already_requested:
    "these units already have an open or completed return request",
  return_not_possible: "this return cannot be requested here",
}

const refuse = (res: MedusaResponse, code: string) => {
  if (code === "not_found" || code === "order_not_found") {
    res.status(404).json(NOT_FOUND)
    return
  }
  res.status(409).json({
    code: code in MESSAGES ? code : "return_not_possible",
    message: MESSAGES[code] ?? MESSAGES.return_not_possible,
  })
}

/**
 * POST /store/ac/self-service/return-request (commerce-operations.md 15).
 * Creates a post-purchase return request under the store's policy; it goes
 * to review and an admin decides. Units that already have a return request
 * (not rejected or cancelled) cannot be requested again (IR-W2-54 M2).
 * Without `lines` every unit still returnable is requested.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const ctx = await begin(req, res)
  if (!ctx) return
  const body = parseBody(returnBody, req, res)
  if (!body) return
  const order = await proven(req, res, ctx.store, ctx.logger, body.order)
  if (!order) return
  type Created = Awaited<ReturnType<typeof createReturn>>
  let saved: Created | undefined
  let started = false
  let outcome: { refused: string } | Created
  try {
    // One money or stock change per order at a time (IR-W2-70): the
    // open-quantity check and the insert run under the order's money lock
    // (`ac:order-money:<order>` and its cart keys, explicit lease), shared
    // with admin cancels, refunds and webhook captures. A concurrent twin
    // waits, then sees the first request: return_already_requested.
    outcome = await withOrderMoneyLock(req.scope, order.order_id, async () => {
      started = true
      const { items, returns } = await readReturnState(
        req.scope,
        ctx.store,
        order.order_id
      )
      const plan = planReturn(items, returns, body.lines)
      if (!plan.ok) return { refused: plan.code }
      saved = await createReturn(req.scope, {
        store_id: ctx.store,
        order_id: order.order_id,
        lines: plan.lines,
        reason_code: body.reason_code,
        idempotency_key: returnKey(
          order.order_id,
          plan.lines,
          body.reason_code
        ),
        actor: {
          type: "system",
          id: `${SELF_SERVICE_ACTOR_ID}:${order.identity}`,
        },
      })
      return saved
    })
  } catch (e) {
    if (saved) {
      // The request is stored; only releasing the lock failed (its lease
      // frees the key). The customer's request stands (IR-W2-70 low).
      ctx.logger.warn(
        formatLog("self-service", "return.lock_release_failed", {
          store_id: ctx.store,
          order_id: order.order_id,
        })
      )
      outcome = saved
    } else if (e instanceof OrderBusyError) {
      res
        .status(409)
        .json({ code: ORDER_BUSY_CODE, message: ORDER_BUSY_MESSAGE })
      return
    } else if (!started) {
      // Locking or lookup failed before anything ran (Redis or DB down).
      res.status(503).json({ code: "unavailable", message: "Try again later" })
      return
    } else {
      const x = e as { code?: unknown; status?: unknown } | null
      if (
        typeof x?.code === "string" &&
        typeof x.status === "number" &&
        x.status >= 400 &&
        x.status < 500
      ) {
        refuse(res, x.code)
        return
      }
      throw e
    }
  }
  if ("refused" in outcome) {
    refuse(res, outcome.refused)
    return
  }
  const r = outcome
  ctx.logger.info(
    formatLog("self-service", "return.requested", {
      store_id: ctx.store,
      order_id: order.order_id,
      return_request_id: r.return_request.id,
      identity: order.identity,
      created: r.created,
    })
  )
  res.status(202).json({
    status: r.return_request.status,
    return_request_id: r.return_request.id,
  })
}
