import { Modules } from "@medusajs/framework/utils"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { formatLog } from "../../../../../lib/log"
import {
  NOT_FOUND,
  SELF_SERVICE_ACTOR_ID,
  planReturn,
  returnBody,
  returnKey,
} from "../../../../../lib/self-service"
import { POST_PURCHASE_MODULE } from "../../../../../modules/post-purchase"
import type PostPurchaseModuleService from "../../../../../modules/post-purchase/service"
import { createReturn } from "../../../../../workflows/post-purchase/flows"
import { resolveOrderPayments } from "../../../../../workflows/post-purchase/sources"
import { begin, parseBody, proven } from "../shared"

const LOCK_TIMEOUT_S = 10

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
  const locking = req.scope.resolve(Modules.LOCKING)
  let started = false
  try {
    // One request per order at a time: the open-quantity check and the
    // insert run under the lock, so a concurrent twin sees the first
    // request and gets return_already_requested.
    const r = await locking.execute(
      `ac:self-service-return:${order.order_id}`,
      async () => {
        started = true
        const facts = await resolveOrderPayments(req.scope).read(order.order_id)
        const existing = await req.scope
          .resolve<PostPurchaseModuleService>(POST_PURCHASE_MODULE)
          .listReturns({
            store_id: ctx.store,
            order_id: order.order_id,
            limit: 200,
          })
        const plan = planReturn(facts?.lines ?? [], existing, body.lines)
        if (!plan.ok) return { refused: plan.code }
        return await createReturn(req.scope, {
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
      },
      { timeout: LOCK_TIMEOUT_S }
    )
    if ("refused" in r) {
      refuse(res, r.refused)
      return
    }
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
  } catch (e) {
    if (!started) {
      res.status(503).json({
        code: "busy",
        message: "another request for this order is running, try again",
      })
      return
    }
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
