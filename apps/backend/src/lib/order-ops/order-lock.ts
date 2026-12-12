import { Modules } from "@medusajs/framework/utils"
import { envInt } from "../rate-limit"

/**
 * One money or stock action per order at a time (AG-015-12). The HTTP guard
 * (src/api/guards/order-money-lock.ts) and code that moves money outside
 * Medusa's routes (the post-purchase refund execute) share this key.
 *
 * Across backend instances only with Redis locking, so production needs
 * REDIS_URL (medusa-config.ts); without it Medusa's in-memory provider locks
 * per process.
 */

export const ORDER_BUSY_CODE = "order_busy"
export const ORDER_BUSY_MESSAGE =
  "Another change to this order is running; try again"

export const orderMoneyLockKey = (orderId: string) =>
  `ac:order-money:${orderId}`

export type Locking = {
  execute<T>(
    keys: string | string[],
    job: () => Promise<T>,
    args?: { timeout?: number; expire?: number }
  ): Promise<T>
}

/** Seconds a call waits for the order's lock before answering busy. */
export const lockWaitSeconds = () => envInt("ORDER_LOCK_WAIT_SECONDS", 20)

/** The locking library's own timeout ("Timed-out acquiring lock."). */
export function isLockTimeout(e: unknown): boolean {
  return /timed-out acquiring lock/i.test(String((e as Error)?.message ?? ""))
}

/** Thrown by withOrderMoneyLock when the order stays busy. */
export class OrderBusyError extends Error {
  readonly code = ORDER_BUSY_CODE
  constructor() {
    super(ORDER_BUSY_MESSAGE)
    this.name = "OrderBusyError"
  }
}

type Resolver = { resolve: (key: string) => unknown }

/**
 * Runs `fn` under the order's lock. A lock timeout becomes OrderBusyError;
 * any other locking error (Redis down) is rethrown as it is.
 */
export async function withOrderMoneyLock<T>(
  scope: Resolver,
  orderId: string,
  fn: () => Promise<T>
): Promise<T> {
  const locking = scope.resolve(Modules.LOCKING) as Locking
  let started = false
  try {
    return await locking.execute(
      orderMoneyLockKey(orderId),
      () => {
        started = true
        return fn()
      },
      { timeout: lockWaitSeconds() }
    )
  } catch (e) {
    if (!started && isLockTimeout(e)) throw new OrderBusyError()
    throw e
  }
}
