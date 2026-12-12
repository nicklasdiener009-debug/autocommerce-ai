import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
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

/**
 * Lease of each order lock key (IR-W2-59), passed explicitly to `execute`.
 * Medusa's Redis provider renews the lease every third of it while the job
 * runs, so it does not limit how long a live holder keeps the key (the HTTP
 * guard's ORDER_LOCK_MAX_HOLD_SECONDS does). It bounds how long a holder
 * that crashed blocks the order: the key frees itself after this many
 * seconds. Release is owner-only (a per-call `execute:<uuid>` owner and a
 * compare-and-delete), so one call never frees another's lock.
 */
export const lockLeaseSeconds = () => envInt("ORDER_LOCK_LEASE_SECONDS", 60)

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
type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

/**
 * Every key an order's money action takes, in the order they are taken:
 * `ac:order-money:<order>` first, then the bare id of each cart the order
 * came from (AG-015-12b). Medusa's payment webhook (processPaymentWorkflow,
 * the Stripe capture) holds the cart's lock, keyed by the bare cart id, from
 * before it captures until after; taking the cart key as well serialises a
 * webhook capture with admin cancels, refunds and fulfilments of the order.
 * The webhook takes only the cart key, so the fixed order (order key, then
 * carts sorted) leaves no lock cycle.
 */
export async function orderLockKeys(
  query: Query,
  orderId: string
): Promise<string[]> {
  const { data } = await query.graph({
    entity: "order_cart",
    fields: ["cart_id"],
    filters: { order_id: orderId },
  })
  const carts = [
    ...new Set(
      data
        .map((d) => d?.cart_id)
        .filter((c): c is string => typeof c === "string" && c.length > 0)
    ),
  ].sort()
  return [orderMoneyLockKey(orderId), ...carts]
}

/**
 * Takes `keys` one after another (never in parallel: two callers each
 * holding one key and waiting for the other would both time out), then runs
 * `job`. Releases in reverse order. Each key waits at most `timeout` seconds.
 */
export function executeWithKeys<T>(
  locking: Locking,
  keys: string[],
  job: () => Promise<T>,
  timeout: number
): Promise<T> {
  const [first, ...rest] = keys
  return locking.execute(
    first,
    rest.length ? () => executeWithKeys(locking, rest, job, timeout) : job,
    { timeout, expire: lockLeaseSeconds() }
  )
}

/**
 * Runs `fn` under the order's lock (all of `orderLockKeys`). A lock timeout
 * becomes OrderBusyError; any other locking or lookup error (Redis or the
 * database down) is rethrown as it is, so nothing runs (fail closed).
 */
export async function withOrderMoneyLock<T>(
  scope: Resolver,
  orderId: string,
  fn: () => Promise<T>
): Promise<T> {
  const locking = scope.resolve(Modules.LOCKING) as Locking
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as Query
  const keys = await orderLockKeys(query, orderId)
  let started = false
  try {
    return await executeWithKeys(
      locking,
      keys,
      () => {
        started = true
        return fn()
      },
      lockWaitSeconds()
    )
  } catch (e) {
    if (!started && isLockTimeout(e)) throw new OrderBusyError()
    throw e
  }
}
