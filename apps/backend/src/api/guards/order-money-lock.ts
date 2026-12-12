import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { envInt } from "../../lib/rate-limit"
import { formatLog } from "../../lib/log"

/**
 * One order's money and stock actions run one at a time (AG-015-12).
 *
 * Medusa's admin cancel (cancelOrderWorkflow) and payment refund routes take
 * no lock on the order. The load test found two races on main:
 * 1. a cancel next to a refund: the refund's pending row counts as refunded,
 *    so the cancel refunds nothing and cancels a paid order whose money stays
 *    captured (the provider then refuses the refund, and the row is dropped);
 * 2. two cancels: the loser fails on the order change and its compensation
 *    puts back the reservations the winner had released, so a cancelled order
 *    keeps its stock reserved for ever.
 * This middleware holds a Redis lock on the order (`ac:order-money:<order>`)
 * from before the route runs until its response is sent, across backend
 * instances. A call that cannot get the lock in time answers 409
 * `order_busy` and changes nothing.
 */

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }
type Locking = {
  execute<T>(
    keys: string | string[],
    job: () => Promise<T>,
    args?: { timeout?: number; expire?: number }
  ): Promise<T>
}

export const ORDER_BUSY_CODE = "order_busy"
export const orderMoneyLockKey = (orderId: string) =>
  `ac:order-money:${orderId}`

/** The order behind the request: the route's id, or the payment's order. */
export async function orderIdFor(
  req: MedusaRequest,
  kind: "order" | "payment"
): Promise<string | null> {
  const id = String(req.params?.id ?? "")
  if (!id) return null
  if (kind === "order") return id
  const query = req.scope.resolve<Query>(ContainerRegistrationKeys.QUERY)
  const { data: payments } = await query.graph({
    entity: "payment",
    fields: ["id", "payment_collection_id"],
    filters: { id },
  })
  const pc = payments[0]?.payment_collection_id
  if (typeof pc !== "string") return null
  const { data: links } = await query.graph({
    entity: "order_payment_collection",
    fields: ["order_id"],
    filters: { payment_collection_id: pc },
  })
  const orderId = links[0]?.order_id
  return typeof orderId === "string" ? orderId : null
}

export function orderMoneyLock(kind: "order" | "payment") {
  return async function orderMoneyLockMiddleware(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn(m: string): void
    }
    let orderId: string | null
    try {
      orderId = await orderIdFor(req, kind)
    } catch {
      // Fail closed: without the order we cannot serialize the action.
      logger.warn(formatLog("order-lock", "lookup_failed", { kind }))
      res.status(503).json({ code: "unavailable", message: "Try again later" })
      return
    }
    // Unknown payment or order: Medusa's own route answers (404).
    if (!orderId) return next()

    const locking = req.scope.resolve<Locking>(Modules.LOCKING)
    let started = false
    try {
      await locking.execute(
        orderMoneyLockKey(orderId),
        () =>
          new Promise<void>((resolve) => {
            res.once("finish", () => resolve())
            res.once("close", () => resolve())
            started = true
            next()
          }),
        { timeout: envInt("ORDER_LOCK_WAIT_SECONDS", 20) }
      )
    } catch {
      if (started) {
        // The route ran (or runs); its own answer stands.
        logger.warn(formatLog("order-lock", "lock_lost", { order_id: orderId }))
        return
      }
      logger.warn(formatLog("order-lock", "busy", { order_id: orderId, kind }))
      res.status(409).json({
        code: ORDER_BUSY_CODE,
        message: "Another change to this order is running; try again",
      })
    }
  }
}
