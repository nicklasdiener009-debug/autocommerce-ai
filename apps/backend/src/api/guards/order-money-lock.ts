import { finished } from "node:stream"
import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { envInt } from "../../lib/rate-limit"
import { formatLog } from "../../lib/log"
import {
  ORDER_BUSY_CODE,
  ORDER_BUSY_MESSAGE,
  executeWithKeys,
  isLockTimeout,
  lockWaitSeconds,
  orderLockKeys,
  orderMoneyLockKey,
  type Locking,
} from "../../lib/order-ops/order-lock"

export { ORDER_BUSY_CODE, orderMoneyLockKey }

/**
 * One order's money and stock actions run one at a time (AG-015-12).
 *
 * Medusa's admin order routes (cancel, fulfilments, order changes) and
 * payment routes (refund, capture, mark-as-paid) take no lock on the order.
 * The load test found that a cancel racing a refund or another cancel left a
 * cancelled order with its stock still reserved (the losing cancel's
 * compensation puts the released reservations back). This middleware holds
 * the order's lock (`ac:order-money:<order>`, shared with the post-purchase
 * refund execute) from before the route runs until the route has finished.
 *
 * - Not free within ORDER_LOCK_WAIT_SECONDS (20): 409 `order_busy`, nothing
 *   runs. A locking error other than the timeout (Redis down): 503.
 * - The client went away while waiting: the route does not run.
 * - The client goes away while the route runs: the lock is held until the
 *   route ends its response (Medusa keeps running the workflow), at most
 *   ORDER_LOCK_MAX_HOLD_SECONDS (180).
 * - The target (payment, claim, ...) does not exist: Medusa's route answers
 *   (404). It exists but belongs to no order: 409 `order_not_found`, nothing
 *   runs (fail closed).
 * - Across instances only with Redis locking (REDIS_URL, a production
 *   requirement).
 * - Stripe webhook captures (AG-015-12b): Medusa's processPaymentWorkflow
 *   captures while holding the cart's lock (bare cart id). This guard takes
 *   the order key and then the key of the order's cart (`orderLockKeys`),
 *   so a webhook capture and an admin cancel, refund or fulfilment of the
 *   same order never overlap. A webhook that cannot get the cart lock within
 *   Medusa's 30 s fails and captures nothing (fail closed).
 * - Checks that must see the order as it is under the lock (F-01's paid
 *   cancel refusal, IR-W2-51 F4) go in `inside`: they run after every key is
 *   held and before the route, and an answer from them releases the lock.
 */

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

/** How the route names its order. */
export type OrderTarget =
  | "order"
  | "body_order"
  | "payment"
  | "payment_collection"
  | "claim"
  | "exchange"
  | "return"
  | "fulfillment"

const ENTITY: Record<"claim" | "exchange" | "return", string> = {
  claim: "order_claim",
  exchange: "order_exchange",
  return: "return",
}

/**
 * The order behind the request. `undefined`: no such target (the route
 * answers). `null`: the target exists but has no order.
 */
export async function orderIdFor(
  req: MedusaRequest,
  target: OrderTarget
): Promise<string | null | undefined> {
  if (target === "body_order") {
    const id = (req.body as any)?.order_id
    return typeof id === "string" && id ? id : undefined
  }
  const id = String(req.params?.id ?? "")
  if (!id) return undefined
  if (target === "order") return id
  const query = req.scope.resolve<Query>(ContainerRegistrationKeys.QUERY)
  if (target === "fulfillment") return orderOfFulfillment(query, id)
  if (target === "claim" || target === "exchange" || target === "return") {
    const { data } = await query.graph({
      entity: ENTITY[target],
      fields: ["id", "order_id"],
      filters: { id },
    })
    if (!data.length) return undefined
    return typeof data[0].order_id === "string" ? data[0].order_id : null
  }
  let collectionId = id
  if (target === "payment") {
    const { data } = await query.graph({
      entity: "payment",
      fields: ["id", "payment_collection_id"],
      filters: { id },
    })
    if (!data.length) return undefined
    if (typeof data[0].payment_collection_id !== "string") return null
    collectionId = data[0].payment_collection_id
  } else {
    const { data } = await query.graph({
      entity: "payment_collection",
      fields: ["id"],
      filters: { id },
    })
    if (!data.length) return undefined
  }
  const { data: links } = await query.graph({
    entity: "order_payment_collection",
    fields: ["order_id"],
    filters: { payment_collection_id: collectionId },
  })
  const orderId = links[0]?.order_id
  return typeof orderId === "string" ? orderId : null
}

/** An order's fulfilment, or a return's (via the return's order). */
async function orderOfFulfillment(
  query: Query,
  id: string
): Promise<string | null | undefined> {
  const { data: links } = await query.graph({
    entity: "order_fulfillment",
    fields: ["order_id"],
    filters: { fulfillment_id: id },
  })
  if (typeof links[0]?.order_id === "string") return links[0].order_id
  const { data } = await query.graph({
    entity: "fulfillment",
    fields: ["id"],
    filters: { id },
  })
  if (!data.length) return undefined
  const { data: returns } = await query.graph({
    entity: "return_fulfillment",
    fields: ["return_id"],
    filters: { fulfillment_id: id },
  })
  const returnId = returns[0]?.return_id
  if (typeof returnId !== "string") return null
  const { data: ret } = await query.graph({
    entity: "return",
    fields: ["id", "order_id"],
    filters: { id: returnId },
  })
  return typeof ret[0]?.order_id === "string" ? ret[0].order_id : null
}

type Middleware = (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) => unknown

/** Runs `inside` in order, then `next`; an error goes to `next(err)`. */
function chain(
  inside: Middleware[],
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const step =
    (i: number) =>
    (err?: unknown): void => {
      if (err !== undefined || i >= inside.length) {
        ;(next as (e?: unknown) => void)(err)
        return
      }
      Promise.resolve()
        .then(() => inside[i](req, res, step(i + 1) as MedusaNextFunction))
        .catch((e) =>
          (next as (e?: unknown) => void)(e ?? new Error("check failed"))
        )
    }
  step(0)()
}

export function orderMoneyLock(target: OrderTarget, inside: Middleware[] = []) {
  return async function orderMoneyLockMiddleware(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn(m: string): void
    }
    let orderId: string | null | undefined
    let keys: string[] = []
    try {
      orderId = await orderIdFor(req, target)
      if (orderId) {
        keys = await orderLockKeys(
          req.scope.resolve<Query>(ContainerRegistrationKeys.QUERY),
          orderId
        )
      }
    } catch {
      // Fail closed: without the order we cannot serialise the action.
      logger.warn(formatLog("order-lock", "lookup_failed", { target }))
      res.status(503).json({ code: "unavailable", message: "Try again later" })
      return
    }
    if (orderId === undefined) return next()
    if (orderId === null) {
      res.status(409).json({
        code: "order_not_found",
        message: "This target belongs to no order",
      })
      return
    }

    const gone = () =>
      res.destroyed || res.writableEnded || !!req.socket?.destroyed
    const locking = req.scope.resolve<Locking>(Modules.LOCKING)
    let started = false
    let abandoned = false
    try {
      await executeWithKeys(
        locking,
        keys,
        () =>
          new Promise<void>((resolve) => {
            if (gone()) {
              abandoned = true
              resolve()
              return
            }
            let timer: ReturnType<typeof setTimeout> | undefined
            const done = () => {
              if (timer) clearTimeout(timer)
              resolve()
            }
            timer = setTimeout(
              () => {
                logger.warn(
                  formatLog("order-lock", "max_hold_reached", {
                    order_id: orderId,
                  })
                )
                done()
              },
              envInt("ORDER_LOCK_MAX_HOLD_SECONDS", 180) * 1000
            )
            // The route has finished when it ends its response, also on a
            // socket the client already closed (then "finish" never comes).
            const end = res.end
            res.end = function (this: unknown, ...args: unknown[]) {
              res.end = end
              done()
              return (end as (...a: unknown[]) => unknown).apply(this, args)
            } as typeof res.end
            finished(res, () => {
              if (res.writableFinished) done()
            })
            started = true
            chain(inside, req, res, next)
          }),
        lockWaitSeconds()
      )
    } catch (e) {
      if (started) {
        // The route ran (or runs); its own answer stands.
        logger.warn(formatLog("order-lock", "lock_lost", { order_id: orderId }))
        return
      }
      if (isLockTimeout(e)) {
        logger.warn(
          formatLog("order-lock", "busy", { order_id: orderId, target })
        )
        res
          .status(409)
          .json({ code: ORDER_BUSY_CODE, message: ORDER_BUSY_MESSAGE })
        return
      }
      logger.warn(
        formatLog("order-lock", "unavailable", { order_id: orderId, target })
      )
      res.status(503).json({ code: "unavailable", message: "Try again later" })
      return
    }
    if (abandoned) {
      logger.warn(
        formatLog("order-lock", "client_gone", { order_id: orderId, target })
      )
    }
  }
}
