import { finished } from "node:stream"
import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { envInt } from "../../lib/rate-limit"
import { formatLog } from "../../lib/log"

/**
 * One guest e-mail is attached to a cart one request at a time (AG-007-21).
 *
 * Medusa's cart update finds or creates the guest customer for `email`
 * without a lock. Parallel first use of one address (two tabs, a double
 * click, two carts) makes the losers answer 400 "Customer with email ...
 * already exists" although nothing is wrong. This guard serialises cart
 * updates that carry an e-mail under the lock `ac:guest-customer:<email>`
 * (trimmed, lower case), so the second request finds the customer the first
 * one created. Nothing in node_modules is patched.
 *
 * - Requests without an e-mail in the body run unlocked.
 * - Lock not free within GUEST_CUSTOMER_LOCK_WAIT_SECONDS (10): 409
 *   `customer_busy`, nothing runs; the shopper retries. Another locking error
 *   (Redis down): 503.
 * - The lock is held until the route ends its response, at most
 *   GUEST_CUSTOMER_LOCK_MAX_HOLD_SECONDS (60).
 * - Across instances only with Redis locking (REDIS_URL, a production
 *   requirement); otherwise Medusa's in-memory provider locks per process.
 */

type Locking = {
  execute<T>(
    keys: string | string[],
    job: () => Promise<T>,
    args?: { timeout?: number; expire?: number }
  ): Promise<T>
}

export const CUSTOMER_BUSY_CODE = "customer_busy"

/** The lock key for an e-mail, or null when the body has none. */
export function guestCustomerLockKey(body: unknown): string | null {
  const email = (body as { email?: unknown } | null | undefined)?.email
  if (typeof email !== "string") return null
  const canonical = email.trim().toLowerCase()
  return canonical ? `ac:guest-customer:${canonical}` : null
}

export async function guestCustomerLock(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const key = guestCustomerLockKey(req.body)
  if (!key) return next()
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as {
    warn(m: string): void
  }
  const locking = req.scope.resolve<Locking>(Modules.LOCKING)
  let started = false
  try {
    await locking.execute(
      key,
      () =>
        new Promise<void>((resolve) => {
          if (res.destroyed || res.writableEnded || req.socket?.destroyed) {
            resolve()
            return
          }
          const timer = setTimeout(
            () => {
              logger.warn(
                formatLog("guest-customer-lock", "max_hold_reached", {})
              )
              done()
            },
            envInt("GUEST_CUSTOMER_LOCK_MAX_HOLD_SECONDS", 60) * 1000
          )
          const done = () => {
            clearTimeout(timer)
            resolve()
          }
          const end = res.end
          res.end = function (this: unknown, ...args: unknown[]) {
            res.end = end
            done()
            return (end as (...a: unknown[]) => unknown).apply(this, args)
          } as typeof res.end
          finished(res, () => done())
          started = true
          next()
        }),
      { timeout: envInt("GUEST_CUSTOMER_LOCK_WAIT_SECONDS", 10) }
    )
  } catch (e) {
    if (started) return // the route ran; its own answer stands
    if (/timed-out acquiring lock/i.test(String((e as Error)?.message))) {
      logger.warn(formatLog("guest-customer-lock", "busy", {}))
      res.status(409).json({
        code: CUSTOMER_BUSY_CODE,
        message: "Another update with this e-mail is running; try again",
      })
      return
    }
    logger.warn(formatLog("guest-customer-lock", "unavailable", {}))
    res.status(503).json({ code: "unavailable", message: "Try again later" })
  }
}
