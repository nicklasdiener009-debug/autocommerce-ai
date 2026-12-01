import type { RateLimitConfig } from "../contract"

/**
 * Client-side rate limit per supplier (supplier-pipeline.md section 5.1): a
 * token bucket for requests per minute plus a concurrency cap. In-process is
 * enough because one run per supplier and domain holds a lock (section 11).
 */

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>

export const defaultSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"))
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(signal?.reason ?? new Error("aborted"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })

export class SupplierRateLimiter {
  private tokens: number
  private last: number
  private active = 0
  private waiters: (() => void)[] = []
  readonly capacity: number

  constructor(
    readonly config: RateLimitConfig,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = defaultSleep
  ) {
    // Small burst: at most 5 requests (or the per-minute rate, if lower).
    this.capacity = Math.max(1, Math.min(config.requests_per_minute, 5))
    this.tokens = this.capacity
    this.last = now()
  }

  private refill() {
    const t = this.now()
    const perMs = this.config.requests_per_minute / 60_000
    this.tokens = Math.min(this.capacity, this.tokens + (t - this.last) * perMs)
    this.last = t
  }

  /** Waits for a concurrency slot and a token; returns the release function. */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    while (this.active >= this.config.max_concurrent) {
      await new Promise<void>((r) => this.waiters.push(r))
    }
    this.active++
    try {
      for (;;) {
        this.refill()
        if (this.tokens >= 1) {
          this.tokens -= 1
          break
        }
        const perMs = this.config.requests_per_minute / 60_000
        await this.sleep(Math.ceil((1 - this.tokens) / perMs), signal)
      }
    } catch (e) {
      this.release()
      throw e
    }
    let released = false
    return () => {
      if (!released) {
        released = true
        this.release()
      }
    }
  }

  private release() {
    this.active--
    this.waiters.shift()?.()
  }
}

const limiters = new Map<string, SupplierRateLimiter>()

/** One limiter per supplier per process; a changed config replaces it. */
export function limiterFor(
  supplierId: string,
  config: RateLimitConfig,
  now?: () => number,
  sleep?: Sleep
): SupplierRateLimiter {
  const existing = limiters.get(supplierId)
  if (
    existing &&
    existing.config.requests_per_minute === config.requests_per_minute &&
    existing.config.max_concurrent === config.max_concurrent
  ) {
    return existing
  }
  const created = new SupplierRateLimiter(config, now, sleep)
  limiters.set(supplierId, created)
  return created
}
